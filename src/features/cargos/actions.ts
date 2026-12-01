// src/features/cargos/actions.ts
'use server';

import { pool } from '@/lib/db';
import { revalidatePath } from 'next/cache';
import { refrescarAvisos } from '@/features/avisos/refrescar';
import { leerPeriodos } from '@/features/vigencia/db';
import { puedeQuitarse } from './services';

// Única forma de sacar un cargo: a mano, uno por uno y con motivo. Desactivar,
// finalizar o cambiar la fecha de finalización de un servicio nunca lo hacen.
// La fila completa queda guardada en historial_ediciones (datos_nuevos lleva
// "quitado" y el motivo).
export async function quitarCargo(id: string, motivo: string): Promise<{ ok: true } | { ok: false; error: string }> {
    const texto = motivo.trim();
    if (texto.length < 3 || texto.length > 500) {
        return { ok: false, error: 'Escribí un motivo de entre 3 y 500 caracteres' };
    }

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        // Mismo orden de bloqueos para todos: pagos del cliente (ver crearPago)
        // y después el servicio (ver bloquearServicio en services/actions.ts).
        const { rows: [referencia] } = await client.query(
            'SELECT cliente_id, servicio_id FROM cargos WHERE id = $1', [id]
        );
        if (!referencia) {
            await client.query('ROLLBACK');
            return { ok: false, error: 'Ese cargo ya no existe' };
        }
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`pago:${referencia.cliente_id}`]);
        const { rows: [servicio] } = await client.query(
            'SELECT estado, fecha_fin::text AS fecha_fin FROM servicios WHERE id = $1 FOR UPDATE',
            [referencia.servicio_id]
        );
        const { rows: [cargo] } = await client.query(
            `SELECT c.vencimiento,
                    LEAST(c.monto, GREATEST(0,
                      (SELECT COALESCE(SUM(p.monto), 0) FROM pagos p WHERE p.servicio_id = c.servicio_id)
                      - (SELECT COALESCE(SUM(o.monto), 0) FROM cargos o WHERE o.servicio_id = c.servicio_id AND o.id <> c.id)
                    )) AS monto_cubierto,
                    NOT EXISTS (
                      SELECT 1 FROM cargos o WHERE o.servicio_id = c.servicio_id
                        AND (o.periodo, o.created_at, o.id) > (c.periodo, c.created_at, c.id)
                    ) AS es_ultimo
             FROM cargos c WHERE c.id = $1`,
            [id]
        );
        if (!servicio || !cargo || !puedeQuitarse({
            vencimiento: cargo.vencimiento,
            montoCubierto: Number(cargo.monto_cubierto),
            esUltimo: cargo.es_ultimo,
            servicioEstado: servicio.estado,
            servicioFechaFin: servicio.fecha_fin,
            servicioPeriodos: await leerPeriodos(client, 'servicio_id', referencia.servicio_id),
        })) {
            await client.query('ROLLBACK');
            return { ok: false, error: 'Ese cargo no se puede quitar: revisá si venció, si tiene pagos, si hay otro posterior o si el servicio está activo' };
        }

        await client.query(
            `INSERT INTO historial_ediciones (tabla, registro_id, datos_anteriores, datos_nuevos)
             SELECT 'cargos', c.id, to_jsonb(c), jsonb_build_object('quitado', true, 'motivo', $2::text)
             FROM cargos c WHERE c.id = $1`,
            [id, texto]
        );
        await client.query('DELETE FROM cargos WHERE id = $1', [id]);
        // Ese cobro vuelve a quedar pendiente por si el servicio se reactiva
        // antes de su fecha (mientras caiga en un período desactivado, no se genera).
        await client.query(
            `UPDATE servicios SET proximo_vencimiento = LEAST(proximo_vencimiento, $2), updated_at = now()
             WHERE id = $1 AND frecuencia <> 'UNICO'`,
            [referencia.servicio_id, cargo.vencimiento]
        );
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Error al quitar el cargo:', error);
        return { ok: false, error: 'Ocurrió un error al quitar el cargo' };
    } finally {
        client.release();
    }

    revalidatePath('/pagos');
    revalidatePath('/clientes-y-servicios');
    revalidatePath('/gestion');
    revalidatePath('/dashboard');
    refrescarAvisos();
    return { ok: true };
}
