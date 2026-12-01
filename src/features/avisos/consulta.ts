// Puerta de entrada para un consumidor externo (por ejemplo, un bot). Todavía
// no la usa nadie y NO está publicada en ninguna ruta: quien la conecte tiene
// que autenticar al consumidor antes de armar sus permisos. Es de sólo lectura.
import { pool } from '@/lib/db';
import { getAvisos } from './queries';
import type { Aviso, NivelAviso } from './types';

// "avisos:importes" habilita el detalle, que incluye montos y saldos. Sin ese
// permiso sólo se ve qué asunto hay y qué tan urgente es.
export type PermisoAvisos = 'avisos:leer' | 'avisos:importes';

export interface Consumidor {
    nombre: string;
    permisos: readonly PermisoAvisos[];
}

export interface AvisoPublico {
    clave: string;
    tipo: Aviso['tipo'];
    nivel: NivelAviso;
    titulo: string;
    detalle: string | null; // null sin permiso para ver importes
}

export interface EventoAviso {
    id: string; // creciente: el próximo pedido sigue desde el último recibido
    clave: string;
    tipo: 'ABIERTO' | 'ACTUALIZADO' | 'RESUELTO';
    nivel: NivelAviso;
    titulo: string;
    detalle: string | null;
    fecha: Date;
}

function exigirLectura({ nombre, permisos }: Consumidor) {
    if (!permisos.includes('avisos:leer')) throw new Error(`"${nombre}" no tiene permiso para leer avisos`);
}

const detallePara = ({ permisos }: Consumidor, detalle: string) =>
    permisos.includes('avisos:importes') ? detalle : null;

/** Estado actual: siempre calculado en el momento, nunca leído del historial. */
export async function consultarAvisos(consumidor: Consumidor): Promise<AvisoPublico[]> {
    exigirLectura(consumidor);
    const { pendientes } = await getAvisos();
    return pendientes.map(({ clave, tipo, nivel, titulo, detalle }) => ({
        clave,
        tipo,
        nivel,
        titulo,
        detalle: detallePara(consumidor, detalle),
    }));
}

/**
 * Cambios posteriores a "despuesDe", en orden. Como se guardan de a una
 * sincronización por vez, nunca aparece después uno con un id menor.
 */
export async function leerEventosDeAvisos(
    consumidor: Consumidor,
    despuesDe = '0',
    limite = 50
): Promise<EventoAviso[]> {
    exigirLectura(consumidor);
    const { rows } = await pool.query(
        `SELECT e.id::text AS id, a.clave, e.tipo, e.nivel, a.titulo, e.detalle, e.created_at
         FROM avisos_eventos e
         JOIN avisos a ON a.id = e.aviso_id
         WHERE e.id > $1::bigint
         ORDER BY e.id
         LIMIT $2`,
        [despuesDe, Math.min(Math.max(1, limite), 200)]
    );
    return rows.map((r) => ({
        id: r.id,
        clave: r.clave,
        tipo: r.tipo,
        nivel: r.nivel,
        titulo: r.titulo,
        detalle: detallePara(consumidor, r.detalle),
        fecha: r.created_at,
    }));
}
