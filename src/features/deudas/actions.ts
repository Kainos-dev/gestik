// src/features/deudas/actions.ts
'use server';

import { pool } from '@/lib/db';
import { revalidatePath } from 'next/cache';
import { refrescarAvisos } from '@/features/avisos/refrescar';
import {
    IntegranteSchema,
    IntegranteInput,
    DeudaSchema,
    DeudaInput,
    ReposicionDeudaSchema,
    ReposicionDeudaInput,
    MotivoAnulacionReposicionSchema,
} from './schema';
import { calcularMontoReposicion, REPOSICIONES_DE_CONVERSION } from './services';
import { resolverCotizacionBlue } from '@/lib/cotizacion-dolar';
import { obtenerCotizacionCripto } from '@/lib/cotizacion-cripto';
import {
    SIN_COTIZACION_ARQ,
    columnasDeConversion,
    conversionDeArq,
    esSinCotizacionArq,
} from '@/features/balance-mensual/conversion';
import { dateToSqlDateString } from '@/lib/utils';

// Las acciones que tienen que explicarle algo puntual al usuario devuelven
// un resultado en vez de tirar: en producción Next.js reemplaza el mensaje
// de cualquier error tirado en un server action por uno genérico.
export type ResultadoAccion = { ok: true } | { ok: false; error: string };

function revalidarDeudas() {
    revalidatePath('/gastos');
    revalidatePath('/gestion');
    revalidatePath('/dashboard');
    refrescarAvisos();
}

// ─── Integrantes ────────────────────────────────────────────────────────────

// "Juan", " juan " y "JUAN" son la misma persona: se compara sin mayúsculas
// ni espacios de más para no crear duplicados por accidente.
async function existeIntegranteConNombre(nombre: string, excluirId?: string): Promise<boolean> {
    const { rows } = await pool.query(
        `SELECT 1 FROM integrantes
     WHERE lower(btrim(nombre)) = lower(btrim($1)) AND ($2::text IS NULL OR id <> $2)
     LIMIT 1`,
        [nombre, excluirId ?? null]
    );
    return rows.length > 0;
}

export async function crearIntegrante(data: IntegranteInput): Promise<ResultadoAccion> {
    const parsed = IntegranteSchema.safeParse(data);
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Nombre inválido' };

    if (await existeIntegranteConNombre(parsed.data.nombre)) {
        return { ok: false, error: `Ya existe una persona llamada "${parsed.data.nombre}"` };
    }

    await pool.query(`INSERT INTO integrantes (nombre) VALUES ($1)`, [parsed.data.nombre]);
    revalidatePath('/gastos');
    return { ok: true };
}

// Cambiar el nombre no toca ninguna deuda: todas referencian a la persona por
// id, así que el nombre nuevo se ve solo en todas sus deudas e historiales.
export async function editarIntegrante(id: string, data: IntegranteInput): Promise<ResultadoAccion> {
    const parsed = IntegranteSchema.safeParse(data);
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Nombre inválido' };

    if (await existeIntegranteConNombre(parsed.data.nombre, id)) {
        return { ok: false, error: `Ya existe otra persona llamada "${parsed.data.nombre}"` };
    }

    const { rowCount } = await pool.query(
        `UPDATE integrantes SET nombre = $1, updated_at = now() WHERE id = $2`,
        [parsed.data.nombre, id]
    );
    if (!rowCount) return { ok: false, error: 'La persona no existe' };

    revalidarDeudas();
    return { ok: true };
}

export async function toggleIntegranteActivo(id: string) {
    await pool.query(`UPDATE integrantes SET activo = NOT activo, updated_at = now() WHERE id = $1`, [id]);
    revalidatePath('/gastos');
}

// Sólo se borra una persona SIN ninguna deuda (ni siquiera eliminadas):
// borrarla dejaría sus deudas y reposiciones sin "quién puso la plata". La
// condición va en el mismo DELETE para que no haya ventana entre chequear y
// borrar; además la FK deudas → integrantes (sin cascade) lo impide igual.
// Con deudas, la alternativa segura es "Desactivar".
export async function eliminarIntegrante(id: string): Promise<ResultadoAccion> {
    const { rowCount } = await pool.query(
        `DELETE FROM integrantes i
     WHERE i.id = $1 AND NOT EXISTS (SELECT 1 FROM deudas d WHERE d.integrante_id = i.id)`,
        [id]
    );

    if (!rowCount) {
        const { rows } = await pool.query(`SELECT count(*) AS n FROM deudas WHERE integrante_id = $1`, [id]);
        const n = Number(rows[0]?.n ?? 0);
        if (n > 0) {
            return {
                ok: false,
                error: `No se puede eliminar: tiene ${n} deuda${n === 1 ? '' : 's'} con su historial. Podés desactivarla para que no aparezca al cargar deudas nuevas.`,
            };
        }
        return { ok: false, error: 'La persona no existe' };
    }

    revalidatePath('/gastos');
    return { ok: true };
}

// ─── Deudas ─────────────────────────────────────────────────────────────────

export async function crearDeuda(data: DeudaInput) {
    const parsed = DeudaSchema.parse(data);

    await pool.query(
        `INSERT INTO deudas (integrante_id, descripcion, monto_total, moneda, fecha, notas)
     VALUES ($1, $2, $3, $4, $5, $6)`,
        [parsed.integranteId, parsed.descripcion, parsed.montoTotal, parsed.moneda, parsed.fecha, parsed.notas ?? null]
    );

    revalidatePath('/gastos');
}

export async function editarDeuda(id: string, data: DeudaInput) {
    const parsed = DeudaSchema.parse(data);

    await pool.query(
        `UPDATE deudas
     SET integrante_id = $1, descripcion = $2, monto_total = $3, moneda = $4, fecha = $5, notas = $6, updated_at = now()
     WHERE id = $7 AND eliminada_at IS NULL`,
        [parsed.integranteId, parsed.descripcion, parsed.montoTotal, parsed.moneda, parsed.fecha, parsed.notas ?? null, id]
    );

    revalidarDeudas();
}

// Eliminación lógica: la deuda se oculta pero NO se borra. Un DELETE real
// arrastraría sus reposiciones (ON DELETE CASCADE) y cambiaría "Plata
// disponible en cuenta" y el balance de Gestión, que las descuentan porque
// esa plata salió de verdad. Sólo afecta a la fila con ese id.
export async function eliminarDeuda(id: string): Promise<ResultadoAccion> {
    const { rowCount } = await pool.query(
        `UPDATE deudas SET eliminada_at = now(), updated_at = now() WHERE id = $1 AND eliminada_at IS NULL`,
        [id]
    );
    if (!rowCount) return { ok: false, error: 'La deuda no existe o ya estaba eliminada' };

    revalidarDeudas();
    return { ok: true };
}

export async function restaurarDeuda(id: string): Promise<ResultadoAccion> {
    const { rowCount } = await pool.query(
        `UPDATE deudas d SET eliminada_at = NULL, updated_at = now()
         WHERE id = $1 AND eliminada_at IS NOT NULL AND (to_jsonb(d)->>'deuda_reemplazo_id') IS NULL`,
        [id]
    );
    if (!rowCount) return { ok: false, error: 'La deuda no se puede restaurar. Revisá si fue convertida a otra moneda.' };

    revalidarDeudas();
    return { ok: true };
}

// La cotización (blue venta del día) se resuelve en @/lib/cotizacion-dolar,
// compartida con el registro de cobros de servicios en USD. El formulario la
// muestra con obtenerCotizacionBlue (@/lib/cotizacion-dolar-actions).

// ─── Reposiciones ───────────────────────────────────────────────────────────

export type ResultadoReposicion =
    | { ok: true; tipoCambio: number | null; montoAcreditado: number }
    | { ok: false; error: string };

export async function reponerDeuda(deudaId: string, data: ReposicionDeudaInput): Promise<ResultadoReposicion> {
    const parsed = ReposicionDeudaSchema.safeParse(data);
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Datos inválidos' };
    const reposicion = parsed.data;

    const { rows } = await pool.query(`SELECT moneda FROM deudas WHERE id = $1 AND eliminada_at IS NULL`, [deudaId]);
    const deuda = rows[0];
    if (!deuda) return { ok: false, error: 'La deuda no existe o fue eliminada' };

    // La cotización la decide el servidor (blue venta del día del pago), no
    // el formulario: se guarda junto a la reposición y no se recalcula nunca,
    // así cada pago conserva la cotización con la que se registró.
    let tipoCambio: number | null = null;
    if (reposicion.monedaPago !== deuda.moneda) {
        const cotizacion = await resolverCotizacionBlue(dateToSqlDateString(reposicion.fecha));
        if (!cotizacion.ok) return cotizacion;
        tipoCambio = cotizacion.venta;
    }

    // Redondeado a centavos igual que la columna (numeric(12,2)): lo que se
    // muestra en el aviso de éxito es exactamente lo que queda guardado.
    const monto =
        Math.round(calcularMontoReposicion(reposicion.montoPagado, reposicion.monedaPago, deuda.moneda, tipoCambio) * 100) / 100;
    if (!(monto > 0)) return { ok: false, error: 'El monto es demasiado chico para acreditar a la deuda' };

    const desdeArqEnDolares = reposicion.origenFondos === 'ARQ' && reposicion.monedaPago === 'USD';
    // Antes de la transacción: puede consultar la API.
    if (desdeArqEnDolares) await obtenerCotizacionCripto();

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const conversion = desdeArqEnDolares
            ? await conversionDeArq(client, { monto: reposicion.montoPagado, fecha: reposicion.fecha })
            : null;
        // Volver a comprobar la deuda bajo bloqueo por si se archivó o cambió
        // mientras se resolvía la cotización.
        const { rowCount } = await client.query(
            `INSERT INTO reposiciones_deuda (deuda_id, monto, moneda_pago, monto_pagado, tipo_cambio, fecha, notas,
                                             origen_fondos, arq_usdc, arq_ars, arq_cotizacion, arq_cotizacion_at)
             SELECT d.id, $2, $3, $4, $5, $6, $7, $9, $10, $11, $12, $13
             FROM deudas d
             WHERE d.id = $1 AND d.eliminada_at IS NULL AND d.moneda = $8
             FOR UPDATE`,
            [
                deudaId,
                monto,
                reposicion.monedaPago,
                reposicion.montoPagado,
                tipoCambio,
                reposicion.fecha,
                reposicion.notas ?? null,
                deuda.moneda,
                reposicion.origenFondos,
                ...columnasDeConversion(conversion),
            ]
        );
        await client.query('COMMIT');
        if (!rowCount) return { ok: false, error: 'La deuda se archivó o cambió de moneda. Volvé a abrir el formulario.' };
    } catch (error) {
        await client.query('ROLLBACK');
        if (!esSinCotizacionArq(error)) throw error;
        return { ok: false, error: SIN_COTIZACION_ARQ };
    } finally {
        client.release();
    }

    revalidarDeudas();
    return { ok: true, tipoCambio, montoAcreditado: monto };
}

export async function anularReposicion(deudaId: string, id: string, motivo?: string): Promise<ResultadoAccion> {
    const parsed = MotivoAnulacionReposicionSchema.safeParse(motivo);
    if (!parsed.success) return { ok: false, error: 'El motivo admite hasta 2000 caracteres' };
    return cambiarEstadoReposicion(deudaId, id, false, parsed.data || null);
}

export async function restaurarReposicion(deudaId: string, id: string): Promise<ResultadoAccion> {
    return cambiarEstadoReposicion(deudaId, id, true, null);
}

async function cambiarEstadoReposicion(
    deudaId: string, id: string, restaurar: boolean, motivo: string | null
): Promise<ResultadoAccion> {
    if (REPOSICIONES_DE_CONVERSION.includes(id)) {
        return { ok: false, error: 'Esta reposición pertenece a una corrección histórica' };
    }

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        // El alta de reposiciones también toma este bloqueo de la deuda.
        const { rows: [deuda] } = await client.query(
            'SELECT moneda, eliminada_at, deuda_reemplazo_id FROM deudas WHERE id = $1 FOR UPDATE',
            [deudaId]
        );
        if (!deuda || deuda.eliminada_at || deuda.deuda_reemplazo_id) {
            await client.query('ROLLBACK');
            return { ok: false, error: 'La deuda está archivada o ya no existe' };
        }

        const { rowCount } = await client.query(
            `UPDATE reposiciones_deuda r
             SET anulada_at = CASE WHEN $3 THEN NULL ELSE now() END,
                 motivo_anulacion = $4,
                 anulacion_reversible = NOT $3
             WHERE r.id = $1 AND r.deuda_id = $2
               AND (
                 (NOT $3 AND r.anulada_at IS NULL)
                 OR ($3 AND r.anulada_at IS NOT NULL AND r.anulacion_reversible
                     AND (r.moneda_pago = $5) = (r.tipo_cambio IS NULL)
                     AND r.monto <= (
                         SELECT d.monto_total - COALESCE(SUM(a.monto), 0)
                         FROM deudas d LEFT JOIN reposiciones_deuda a
                           ON a.deuda_id = d.id AND a.anulada_at IS NULL
                         WHERE d.id = r.deuda_id GROUP BY d.id
                     ))
               )`,
            [id, deudaId, restaurar, motivo, deuda.moneda]
        );
        if (!rowCount) {
            await client.query('ROLLBACK');
            return { ok: false, error: restaurar
                ? 'La reposición no se puede restaurar. Revisá su estado, la moneda y el saldo pendiente de la deuda.'
                : 'La reposición ya estaba anulada o no existe' };
        }
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }

    revalidarDeudas();
    return { ok: true };
}
