// src/features/clients/actions-eliminacion.ts
'use server';

import { z } from 'zod';
import { revalidatePath } from 'next/cache';
import { pool } from '@/lib/db';
import { refrescarAvisos } from '@/features/avisos/refrescar';
import { hoyEnArgentina } from '@/features/services/calendario';
import { insertarPeriodo } from '@/features/vigencia/db';
import { calcularResumenEliminacion, calcularResumenRestauracion, type ResumenEliminacion, type ResumenRestauracion } from './eliminacion';

// Eliminar un cliente es LÓGICO, transaccional y reversible: no se borra ninguna
// fila. Sus ingresos (pagos) se archivan en registros_anulados con el mismo
// mecanismo de las anulaciones (así dejan de contar en cuentas, Balance Mensual
// y Gestión General sin tocar ninguna consulta), sus cargos se retiran
// (retirado_at), y el cliente queda con eliminado_at, lo que lo saca de las
// listas, de las proyecciones, de los avisos y del cron. clientes_eliminados
// guarda exactamente qué se tocó para poder restaurarlo idéntico.

export type Resultado = { ok: true } | { ok: false; error: string };

const MotivoSchema = z.string().trim().max(500, 'El motivo es demasiado largo');

function revalidar() {
    for (const ruta of ['/clientes-y-servicios', '/pagos', '/dashboard', '/gestion', '/panel', '/avisos']) revalidatePath(ruta);
    refrescarAvisos();
}

/** Lo que se va a ver antes de confirmar. Sólo lee. */
export async function obtenerResumenEliminacion(clienteId: string): Promise<ResumenEliminacion | null> {
    return calcularResumenEliminacion(pool, clienteId);
}

/** Lo que va a pasar al restaurar. Sólo lee. */
export async function obtenerResumenRestauracion(clienteId: string): Promise<ResumenRestauracion | null> {
    return calcularResumenRestauracion(pool, clienteId, hoyEnArgentina());
}

export async function eliminarCliente(clienteId: string, motivo: string, confirmoCobros: boolean): Promise<Resultado> {
    const motivoValido = MotivoSchema.safeParse(motivo ?? '');
    if (!motivoValido.success) return { ok: false, error: motivoValido.error.issues[0]?.message ?? 'Motivo inválido' };

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`pago:${clienteId}`]);
        const { rows: [bloqueado] } = await client.query(
            `SELECT id FROM clientes WHERE id = $1 AND eliminado_at IS NULL FOR UPDATE`,
            [clienteId]
        );
        if (!bloqueado) {
            await client.query('ROLLBACK');
            return { ok: false, error: 'Ese cliente ya fue eliminado o no existe' };
        }
        const resumen = (await calcularResumenEliminacion(client, clienteId))!;
        // La segunda confirmación la exige el servidor, no sólo la pantalla.
        if (resumen.cobros.cantidad > 0 && !confirmoCobros) {
            await client.query('ROLLBACK');
            return { ok: false, error: 'Este cliente tiene ingresos registrados: hace falta la segunda confirmación' };
        }

        const { rows: [{ id: logId }] } = await client.query(
            `INSERT INTO clientes_eliminados (cliente_id, resumen, motivo) VALUES ($1, $2::jsonb, $3) RETURNING id`,
            [clienteId, JSON.stringify(resumen), motivoValido.data || null]
        );
        const motivoRegistro = `Cliente eliminado${motivoValido.data ? `: ${motivoValido.data}` : ''}`;
        const { rows: archivados } = await client.query(
            `INSERT INTO registros_anulados (tabla, registro_id, datos, motivo, cliente_eliminado_id)
             SELECT 'pagos', p.id, to_jsonb(p), $2, $3 FROM pagos p WHERE p.cliente_id = $1
             RETURNING registro_id`,
            [clienteId, motivoRegistro, logId]
        );
        const borrados = await client.query(`DELETE FROM pagos WHERE cliente_id = $1`, [clienteId]);
        if (borrados.rowCount !== archivados.length) throw new Error('No coincide lo archivado con lo retirado de pagos');

        const { rows: retirados } = await client.query(
            `UPDATE cargos SET retirado_at = now(), updated_at = now()
             WHERE cliente_id = $1 AND retirado_at IS NULL RETURNING id`,
            [clienteId]
        );
        await client.query(`UPDATE clientes SET eliminado_at = now(), updated_at = now() WHERE id = $1`, [clienteId]);
        await client.query(
            `UPDATE clientes_eliminados SET cargos_retirados = $2::jsonb, pagos_archivados = $3::jsonb WHERE id = $1`,
            [logId, JSON.stringify(retirados.map((r) => r.id)), JSON.stringify(archivados.map((r) => r.registro_id))]
        );
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Error al eliminar el cliente:', error);
        return { ok: false, error: 'Ocurrió un error al eliminar el cliente. No se cambió nada.' };
    } finally {
        client.release();
    }
    revalidar();
    return { ok: true };
}

export async function restaurarCliente(clienteId: string): Promise<Resultado> {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`pago:${clienteId}`]);
        const { rows: [log] } = await client.query(
            `SELECT id, cargos_retirados FROM clientes_eliminados
             WHERE cliente_id = $1 AND restaurado_at IS NULL FOR UPDATE`,
            [clienteId]
        );
        if (!log) {
            await client.query('ROLLBACK');
            return { ok: false, error: 'Ese cliente no está eliminado' };
        }
        const hoy = hoyEnArgentina();
        const resumen = (await calcularResumenRestauracion(client, clienteId, hoy))!;
        const { rows: [{ desde }] } = await client.query(
            `SELECT (eliminado_at AT TIME ZONE 'UTC')::date::text AS desde FROM clientes_eliminados WHERE id = $1`, [log.id]
        );
        await client.query(`UPDATE clientes SET eliminado_at = NULL, updated_at = now() WHERE id = $1`, [clienteId]);
        // Los servicios activos retoman desde hoy: el tiempo que estuvo eliminado cuenta como
        // desactivado, así el cron no genera cargos de ese período (ver vigencia/periodos.ts).
        // Los que ya estaban desactivados, pausados o convertidos no se tocan.
        for (const s of resumen.serviciosQueReanudan) {
            if (desde < hoy) await insertarPeriodo(client, 'servicio_id', s.id, { desde, hasta: hoy });
        }
        // Sólo los cargos que retiró la eliminación: los que ya estaban retirados siguen así.
        await client.query(
            `UPDATE cargos SET retirado_at = NULL, updated_at = now()
             WHERE cliente_id = $1 AND id IN (SELECT jsonb_array_elements_text($2::jsonb))`,
            [clienteId, JSON.stringify(log.cargos_retirados ?? [])]
        );
        // Los ingresos vuelven idénticos (mismo id, fecha, montos, cuenta y cotización).
        const insertados = await client.query(
            `INSERT INTO pagos
             SELECT (jsonb_populate_record(NULL::pagos, ra.datos)).*
             FROM registros_anulados ra
             WHERE ra.cliente_eliminado_id = $1 AND ra.tabla = 'pagos' AND ra.restaurado_at IS NULL`,
            [log.id]
        );
        const marcados = await client.query(
            `UPDATE registros_anulados SET restaurado_at = now()
             WHERE cliente_eliminado_id = $1 AND tabla = 'pagos' AND restaurado_at IS NULL`,
            [log.id]
        );
        if (insertados.rowCount !== marcados.rowCount) throw new Error('No coincide lo restaurado con lo archivado');
        await client.query(`UPDATE clientes_eliminados SET restaurado_at = now() WHERE id = $1`, [log.id]);
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Error al restaurar el cliente:', error);
        return { ok: false, error: 'Ocurrió un error al restaurar el cliente. No se cambió nada.' };
    } finally {
        client.release();
    }
    revalidar();
    return { ok: true };
}
