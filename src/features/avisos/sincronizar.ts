import { obtenerCotizacionCripto } from '@/lib/cotizacion-cripto';
import { pool } from '@/lib/db';
import { esSeguimientoDeProximo } from './motor';
import { leerAvisos } from './queries';
import type { Avisos } from './types';

export interface ResultadoSincronizacion {
    abiertos: number;
    actualizados: number;
    resueltos: number;
}

// Lo último que esta instancia dejó guardado (ver sincronizarSiCambio).
const estado = globalThis as unknown as { ultimaFirmaAvisos?: string };

const firmaDe = ({ pendientes, seguimiento }: Avisos) =>
    JSON.stringify([
        pendientes.map(({ clave, nivel, titulo, detalle }) => [clave, nivel, titulo, detalle]),
        seguimiento.proximas,
    ]);

/**
 * Guarda en el historial qué avisos se abrieron, cambiaron o se resolvieron, y
 * deja un evento por cada cambio (para una futura mensajería). La pantalla y el
 * contador no la necesitan: calculan los avisos en el momento.
 *
 * También sigue lo de Próximos, sin eventos, para que lo que se cobra o se paga
 * por adelantado quede en Resueltos. Si deja de estar en Próximos por otro
 * motivo (pasó a Pendientes, cambió de fecha, se desactivó), sólo se deja de
 * seguir: no es algo resuelto.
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
        const avisos = await leerAvisos(client, cripto);
        const { pendientes, seguimiento } = avisos;
        const { rows } = await client.query<{ id: string; clave: string; nivel: string; titulo: string; detalle: string }>(
            `SELECT id, clave, nivel, titulo, detalle FROM avisos WHERE resuelto_at IS NULL`
        );
        const abiertos = new Map(rows.filter((f) => !esSeguimientoDeProximo(f.clave)).map((f) => [f.clave, f]));
        const seguidos = new Map(rows.filter((f) => esSeguimientoDeProximo(f.clave)).map((f) => [f.clave, f]));

        const evento = (avisoId: string, tipo: string, nivel: string, detalle: string) =>
            client.query(
                `INSERT INTO avisos_eventos (aviso_id, tipo, nivel, detalle) VALUES ($1, $2, $3, $4)`,
                [avisoId, tipo, nivel, detalle]
            );

        for (const aviso of pendientes) {
            const { clave, nivel, titulo, detalle } = aviso;
            // Un cobro extraordinario se guarda como COBRO: la tabla sólo distingue cobros, pagos y saldos.
            const tipo = aviso.tipo === 'EXTRAORDINARIO' ? 'COBRO' : aviso.tipo;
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

        // Próximos. Por clave, por si un servicio tuviera dos cobros el mismo día.
        for (const [clave, { tipo, titulo, detalle }] of new Map(seguimiento.proximas.map((o) => [o.clave, o]))) {
            const seguido = seguidos.get(clave);
            seguidos.delete(clave);
            if (!seguido) {
                await client.query(
                    `INSERT INTO avisos (clave, tipo, nivel, titulo, detalle) VALUES ($1, $2, 'ATENCION', $3, $4)`,
                    [clave, tipo, titulo, detalle]
                );
            } else if (seguido.titulo !== titulo || seguido.detalle !== detalle) {
                await client.query(
                    `UPDATE avisos SET titulo = $2, detalle = $3, actualizado_at = now() WHERE id = $1`,
                    [seguido.id, titulo, detalle]
                );
            }
        }
        const resueltas = new Set(seguimiento.resueltas);
        for (const { id, clave } of seguidos.values()) {
            if (resueltas.has(clave)) {
                await client.query(`UPDATE avisos SET resuelto_at = now(), actualizado_at = now() WHERE id = $1`, [id]);
                resultado.resueltos++;
            } else {
                // Nunca tuvo eventos: no se pierde nada del historial.
                await client.query('DELETE FROM avisos WHERE id = $1', [id]);
            }
        }
        await client.query('COMMIT');
        estado.ultimaFirmaAvisos = firmaDe(avisos);
        return resultado;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

/**
 * Para cuando alguien abre Gestik: si los avisos cambiaron solos (por ejemplo,
 * empezó otro día y el cron todavía no corrió), el historial los conoce antes
 * de que se resuelvan. Sin cambios no hace nada, así que entrar muchas veces no
 * repite registros.
 */
export async function sincronizarSiCambio(avisos: Avisos): Promise<void> {
    if (firmaDe(avisos) !== estado.ultimaFirmaAvisos) await sincronizarAvisosSinFallar();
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
