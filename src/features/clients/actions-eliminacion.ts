// src/features/clients/actions-eliminacion.ts
'use server';

import { z } from 'zod';
import { revalidatePath } from 'next/cache';
import { pool } from '@/lib/db';
import { refrescarAvisos } from '@/features/avisos/refrescar';
import { calcularResumenEliminacion, type ResumenEliminacion } from './eliminacion';

// Eliminar un cliente es LÓGICO y transaccional: no se borra ninguna fila de datos
// financieros, y no hay forma de restaurarlo desde la interfaz. Sus ingresos (pagos) se archivan en registros_anulados con el mismo
// mecanismo de las anulaciones (así dejan de contar en cuentas, Balance Mensual
// y Gestión General sin tocar ninguna consulta), sus cargos se retiran
// (retirado_at), y el cliente queda con eliminado_at, lo que lo saca de las
// listas, de las proyecciones, de los avisos y del cron. clientes_eliminados
// guarda qué se tocó (auditoría). El historial de Avisos que lo nombra se limpia,
// para que no figure en ninguna sección.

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
        // Historial de Avisos (derivado, no es contable): sale con el cliente. Cobros de sus servicios incluidos.
        const claves = [`cobro:${clienteId}`, `cobro-proximo:${clienteId}`];
        const patrones = resumen.servicios.map((s) => `proximo:cobro:${s.id}:%`);
        const { rows: avisosDelCliente } = await client.query(
            `SELECT id FROM avisos WHERE clave = ANY($1) OR clave LIKE ANY($2)`, [claves, patrones]
        );
        const idsAvisos = avisosDelCliente.map((a) => a.id);
        await client.query(`DELETE FROM avisos_eventos WHERE aviso_id = ANY($1::uuid[])`, [idsAvisos]);
        await client.query(`DELETE FROM avisos WHERE id = ANY($1::uuid[])`, [idsAvisos]);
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
