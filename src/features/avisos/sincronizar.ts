import { obtenerCotizacionCripto } from '@/lib/cotizacion-cripto';
import { pool } from '@/lib/db';
import { leerAvisos } from './queries';

export interface ResultadoSincronizacion {
    abiertos: number;
    actualizados: number;
    resueltos: number;
}

/**
 * Guarda en el historial qué avisos se abrieron, cambiaron o se resolvieron, y
 * deja un evento por cada cambio (para una futura mensajería). La pantalla y el
 * contador no la necesitan: calculan los avisos en el momento.
 *
 * Se puede correr cuantas veces haga falta: sin cambios, no guarda nada. Con el
 * bloqueo, dos corridas simultáneas van de a una, y los avisos se leen recién
 * después de tenerlo (en la misma conexión, para no agotar el pool). Si falla
 * cualquier lectura se revierte todo: nunca cierra un aviso por no poder leerlo.
 */
export async function sincronizarAvisos(): Promise<ResultadoSincronizacion> {
    // Así la capacidad de ARQ se actualiza todos los días con los crons, aunque
    // nadie entre a Gestik. Nunca tira.
    const cripto = await obtenerCotizacionCripto();
    const client = await pool.connect();
    const resultado = { abiertos: 0, actualizados: 0, resueltos: 0 };
    try {
        await client.query('BEGIN');
        await client.query(`SELECT pg_advisory_xact_lock(hashtext('gestik:avisos'))`);
        const { pendientes } = await leerAvisos(client, cripto);
        const { rows } = await client.query<{ id: string; clave: string; nivel: string; titulo: string; detalle: string }>(
            `SELECT id, clave, nivel, titulo, detalle FROM avisos WHERE resuelto_at IS NULL`
        );
        const abiertos = new Map(rows.map((fila) => [fila.clave, fila]));

        const evento = (avisoId: string, tipo: string, nivel: string, detalle: string) =>
            client.query(
                `INSERT INTO avisos_eventos (aviso_id, tipo, nivel, detalle) VALUES ($1, $2, $3, $4)`,
                [avisoId, tipo, nivel, detalle]
            );

        for (const aviso of pendientes) {
            const { clave, tipo, nivel, titulo, detalle } = aviso;
            const abierto = abiertos.get(clave);
            abiertos.delete(clave);
            if (!abierto) {
                const { rows: [{ id }] } = await client.query(
                    `INSERT INTO avisos (clave, tipo, nivel, titulo, detalle) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
                    [clave, tipo, nivel, titulo, detalle]
                );
                await evento(id, 'ABIERTO', nivel, detalle);
                resultado.abiertos++;
            } else if (abierto.nivel !== nivel || abierto.titulo !== titulo || abierto.detalle !== detalle) {
                await client.query(
                    `UPDATE avisos SET nivel = $2, titulo = $3, detalle = $4, actualizado_at = now() WHERE id = $1`,
                    [abierto.id, nivel, titulo, detalle]
                );
                await evento(abierto.id, 'ACTUALIZADO', nivel, detalle);
                resultado.actualizados++;
            }
        }

        // Los que quedaron ya no están entre los vigentes.
        for (const { id, nivel, detalle } of abiertos.values()) {
            await client.query(`UPDATE avisos SET resuelto_at = now(), actualizado_at = now() WHERE id = $1`, [id]);
            await evento(id, 'RESUELTO', nivel, detalle);
            resultado.resueltos++;
        }
        await client.query('COMMIT');
        return resultado;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

/** Para los crons: un problema en el historial no puede hacer fallar la generación. */
export async function sincronizarAvisosSinFallar(): Promise<ResultadoSincronizacion | null> {
    try {
        return await sincronizarAvisos();
    } catch (error) {
        console.error('No se pudo sincronizar el historial de avisos:', error);
        return null;
    }
}
