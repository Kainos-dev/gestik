// src/features/vigencia/db.ts
import type { PoolClient } from 'pg';
import { periodoEnCurso, periodosAlReactivar, type PeriodoDesactivado } from './periodos';

type Duenio = 'servicio_id' | 'gasto_fijo_id';

/** Subconsulta con los períodos de un servicio o gasto fijo, como PeriodoDesactivado[]. */
export function sqlPeriodos(duenio: Duenio, id: string): string {
    return `COALESCE((SELECT json_agg(json_build_object('desde', pd.desde::text, 'hasta', pd.hasta::text)
                                      ORDER BY pd.desde, pd.created_at)
                      FROM periodos_desactivacion pd WHERE pd.${duenio} = ${id}), '[]'::json)`;
}

// Las de abajo se llaman con la fila del servicio o gasto fijo ya bloqueada (y
// en otra consulta: la que espera el bloqueo leería los períodos de antes).

export async function leerPeriodos(client: PoolClient, duenio: Duenio, id: string): Promise<PeriodoDesactivado[]> {
    const { rows } = await client.query(`SELECT ${sqlPeriodos(duenio, '$1')} AS periodos`, [id]);
    return rows[0].periodos;
}

export async function insertarPeriodo(
    client: PoolClient,
    duenio: Duenio,
    id: string,
    { desde, hasta }: PeriodoDesactivado
) {
    await client.query(
        `INSERT INTO periodos_desactivacion (${duenio}, desde, hasta) VALUES ($1, $2::date, $3::date)`,
        [id, desde, hasta]
    );
}

/** Guarda lo mismo que calcula periodosAlReactivar. */
export async function guardarReactivacion(
    client: PoolClient,
    duenio: Duenio,
    id: string,
    { periodos, fecha, hoy, primeraSinGenerar }: {
        periodos: PeriodoDesactivado[];
        fecha: string;
        hoy: string;
        primeraSinGenerar: string | null;
    }
) {
    if (periodoEnCurso(periodos, hoy)) {
        await client.query(
            `UPDATE periodos_desactivacion SET hasta = $2::date, updated_at = now()
             WHERE ${duenio} = $1 AND (hasta IS NULL OR hasta > $3::date)`,
            [id, fecha, hoy]
        );
    } else {
        const nuevo = periodosAlReactivar(periodos, fecha, hoy, primeraSinGenerar).at(-1)!;
        await insertarPeriodo(client, duenio, id, nuevo);
    }
}
