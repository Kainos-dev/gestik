import type { PoolClient } from 'pg';

// Se guarda cuando se desactiva un servicio quitando cargos sin escribir un motivo.
export const MOTIVO_RETIRO_AUTOMATICO = 'Cargo retirado por desactivación del servicio';

export async function archivarRetiroCargos(client: PoolClient, ids: string[], motivo: string, desde?: string) {
    await client.query(
        `INSERT INTO historial_ediciones (tabla, registro_id, datos_anteriores, datos_nuevos)
         SELECT 'cargos', c.id, to_jsonb(c), jsonb_strip_nulls(jsonb_build_object(
             'quitado', true, 'motivo', $2::text, 'desactivado_desde', $3::date))
         FROM cargos c WHERE c.retirado_at IS NULL AND c.id = ANY($1::text[])`,
        [ids, motivo, desde ?? null]
    );
}

