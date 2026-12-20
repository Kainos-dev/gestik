// src/features/ingresos-extraordinarios/conversion-actions.ts
'use server';

import { revalidatePath } from 'next/cache';
import type { PoolClient } from 'pg';
import { pool } from '@/lib/db';
import { refrescarAvisos } from '@/features/avisos/refrescar';
import { nombreServicio } from '@/features/cargos/services';
import {
    ConversionSchema,
    planearConversion,
    type ConversionInput,
    type PlanConversion,
    type ServicioParaConvertir,
} from './conversion';

// Convertir un servicio en ingreso extraordinario es transaccional y NO cambia
// ningún saldo: cada pago pasa a ser un cobro con la misma cuenta, fecha,
// moneda recibida e importe; los cargos pasan a ser cuotas. Los pagos se sacan
// de "pagos" y los cargos se retiran, para que nada cuente dos veces, y todo lo
// original queda en conversiones_servicio (un jsonb) por si hay que revisarlo.
// El servicio queda marcado como convertido: no aparece más, el cron no le
// genera cargos y su cliente se puede eliminar sin tocar el ingreso.

export type ResultadoPrevia = { ok: true; plan: Extract<PlanConversion, { ok: true }>; servicio: { nombre: string; clienteNombre: string } } | { ok: false; error: string };
export type ResultadoConversion = { ok: true; ingresoId: string } | { ok: false; error: string };

async function leerServicio(db: Pick<PoolClient, 'query'>, servicioId: string, bloquear: boolean): Promise<ServicioParaConvertir | string> {
    const { rows: [s] } = await db.query(
        `SELECT s.id, s.moneda::text AS moneda, c.nombre AS cliente_nombre, c.eliminado_at, s.convertido_at,
                s.tipo::text AS tipo, s.nombre_personalizado
         FROM servicios s JOIN clientes c ON c.id = s.cliente_id
         WHERE s.id = $1 ${bloquear ? 'FOR UPDATE OF s' : ''}`,
        [servicioId]
    );
    if (!s) return 'El servicio no existe';
    if (s.eliminado_at) return 'El cliente de ese servicio fue eliminado';
    if (s.convertido_at) return 'Ese servicio ya fue convertido en un ingreso extraordinario';
    const { rows: cargos } = await db.query(
        `SELECT id, (vencimiento AT TIME ZONE 'UTC')::date::text AS vencimiento, monto::float8 AS monto
         FROM cargos WHERE servicio_id = $1 AND retirado_at IS NULL ORDER BY vencimiento, id`,
        [servicioId]
    );
    const { rows: pagos } = await db.query(
        `SELECT id, (fecha AT TIME ZONE 'UTC')::date::text AS fecha, monto::float8 AS monto,
                COALESCE(moneda_pago, moneda)::text AS moneda_pago, COALESCE(monto_pagado, monto)::float8 AS monto_pagado,
                tipo_cambio::float8 AS tipo_cambio, cuenta_destino::text AS cuenta_destino, notas, created_at::text AS created_at
         FROM pagos WHERE servicio_id = $1 ORDER BY fecha, created_at, id`,
        [servicioId]
    );
    return {
        id: s.id,
        nombre: nombreServicio({ servicioTipo: s.tipo, servicioNombrePersonalizado: s.nombre_personalizado }),
        moneda: s.moneda,
        clienteNombre: s.cliente_nombre,
        cargos,
        pagos: pagos.map((p) => ({
            id: p.id,
            fecha: p.fecha,
            monto: p.monto,
            monedaPago: p.moneda_pago,
            montoPagado: p.monto_pagado,
            tipoCambio: p.tipo_cambio,
            cuentaDestino: p.cuenta_destino,
            notas: p.notas,
            createdAt: p.created_at,
        })),
    };
}

/** Sólo lee: lo que pasaría si se confirmara. */
export async function previsualizarConversion(data: ConversionInput): Promise<ResultadoPrevia> {
    const resultado = ConversionSchema.safeParse(data);
    if (!resultado.success) return { ok: false, error: resultado.error.issues[0]?.message ?? 'Datos inválidos' };
    const servicio = await leerServicio(pool, resultado.data.servicioId, false);
    if (typeof servicio === 'string') return { ok: false, error: servicio };
    const plan = planearConversion(servicio, resultado.data);
    if (!plan.ok) return plan;
    return { ok: true, plan, servicio: { nombre: servicio.nombre, clienteNombre: servicio.clienteNombre } };
}

export async function convertirServicioEnIngreso(data: ConversionInput): Promise<ResultadoConversion> {
    const resultado = ConversionSchema.safeParse(data);
    if (!resultado.success) return { ok: false, error: resultado.error.issues[0]?.message ?? 'Datos inválidos' };
    const d = resultado.data;

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { rows: [dueno] } = await client.query(`SELECT cliente_id FROM servicios WHERE id = $1`, [d.servicioId]);
        if (!dueno) {
            await client.query('ROLLBACK');
            return { ok: false, error: 'El servicio no existe' };
        }
        // Mismo candado que los cobros del cliente: nadie registra un pago a mitad de la conversión.
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`pago:${dueno.cliente_id}`]);
        const servicio = await leerServicio(client, d.servicioId, true);
        if (typeof servicio === 'string') {
            await client.query('ROLLBACK');
            return { ok: false, error: servicio };
        }
        const plan = planearConversion(servicio, d);
        if (!plan.ok) {
            await client.query('ROLLBACK');
            return plan;
        }

        const { rows: [ingreso] } = await client.query(
            `INSERT INTO ingresos_extraordinarios (persona, concepto, categoria, monto_total, moneda, modalidad, notas, servicio_origen_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
            [d.persona, d.concepto, d.categoria, plan.total, plan.moneda, d.modalidad, d.notas ?? null, servicio.id]
        );
        for (const c of plan.cuotas) {
            await client.query(
                `INSERT INTO ingresos_extraordinarios_cuotas (ingreso_id, numero, fecha, monto) VALUES ($1, $2, $3, $4)`,
                [ingreso.id, c.numero, c.fecha, c.monto]
            );
        }
        for (const c of plan.cobros) {
            await client.query(
                `INSERT INTO ingresos_extraordinarios_cobros
                   (ingreso_id, fecha, monto, moneda, tipo_cambio, cuenta_destino, monto_recibido, moneda_recibida, notas, pago_origen_id, created_at)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
                [ingreso.id, c.fecha, c.monto, c.moneda, c.tipoCambio, c.cuentaDestino, c.montoRecibido, c.monedaRecibida, c.notas, c.pagoId, c.createdAt]
            );
        }

        // Copia fiel de lo original antes de sacarlo.
        await client.query(
            `INSERT INTO conversiones_servicio (servicio_id, ingreso_id, datos)
             SELECT s.id, $2,
                    jsonb_build_object(
                      'servicio', to_jsonb(s),
                      'cargos', COALESCE((SELECT jsonb_agg(to_jsonb(c)) FROM cargos c WHERE c.servicio_id = s.id AND c.retirado_at IS NULL), '[]'::jsonb),
                      'pagos', COALESCE((SELECT jsonb_agg(to_jsonb(p)) FROM pagos p WHERE p.servicio_id = s.id), '[]'::jsonb)
                    )
             FROM servicios s WHERE s.id = $1`,
            [servicio.id, ingreso.id]
        );
        const borrados = await client.query(`DELETE FROM pagos WHERE servicio_id = $1`, [servicio.id]);
        if (borrados.rowCount !== plan.cobros.length) throw new Error('No coincide lo copiado con lo retirado de pagos');
        await client.query(`UPDATE cargos SET retirado_at = now(), updated_at = now() WHERE servicio_id = $1 AND retirado_at IS NULL`, [servicio.id]);
        await client.query(`UPDATE servicios SET convertido_at = now(), updated_at = now() WHERE id = $1`, [servicio.id]);
        await client.query('COMMIT');

        for (const ruta of ['/clientes-y-servicios', '/pagos', '/dashboard', '/gestion', '/panel', '/avisos']) revalidatePath(ruta);
        refrescarAvisos();
        return { ok: true, ingresoId: ingreso.id };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Error al convertir el servicio:', error);
        return { ok: false, error: 'Ocurrió un error al convertir el servicio. No se cambió nada.' };
    } finally {
        client.release();
    }
}
