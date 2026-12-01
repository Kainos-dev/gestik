import { cache } from 'react';
import { pool, type Consultable } from '@/lib/db';
import { sqlCotizacionBlueVenta } from '@/lib/cotizacion-dolar';
import { getMovimientosPorDia } from '@/features/balance-mensual/queries';
import { getCargos, getCargosDelRequest } from '@/features/cargos/queries';
import { getGastosFijos, getGastosFijosDelRequest } from '@/features/gastos/queries';
import { hoyEnArgentina } from '@/features/services/calendario';
import { calcularAvisos, type DatosAvisos } from './motor';
import type { AvisoResuelto, Avisos } from './types';

// Nunca consulta la API: usa la última cotización guardada.
export async function getBlueVentaHoy(db: Consultable = pool): Promise<number | null> {
    const { rows } = await db.query(`SELECT ${sqlCotizacionBlueVenta('$1')} AS venta`, [hoyEnArgentina()]);
    return rows[0].venta === null ? null : Number(rows[0].venta);
}

/**
 * Los avisos vigentes, calculados en el momento. Dentro de una misma visita se
 * calculan una sola vez (menú y página) y comparten consultas con la página.
 */
export const getAvisos = cache(async (): Promise<Avisos> => {
    // Antes de consultar: si algo cambia en el medio, gana un cálculo posterior.
    const ahora = Date.now();
    const [cargos, gastosFijos, CUENTA, CAJA_AHORRO, ARQ, blueVenta] = await Promise.all([
        getCargosDelRequest(),
        getGastosFijosDelRequest(),
        getMovimientosPorDia('CUENTA'),
        getMovimientosPorDia('CAJA_AHORRO'),
        getMovimientosPorDia('ARQ'),
        getBlueVentaHoy(),
    ]);
    const datos: DatosAvisos = { cargos, gastosFijos, movimientos: { CUENTA, CAJA_AHORRO, ARQ }, blueVenta };
    return calcularAvisos(datos, hoyEnArgentina(), ahora);
});

/** Lo mismo dentro de una transacción: una consulta por vez, en esa conexión. */
export async function leerAvisos(db: Consultable): Promise<Avisos> {
    const cargos = await getCargos(db);
    const gastosFijos = await getGastosFijos(db);
    const CUENTA = await getMovimientosPorDia('CUENTA', db);
    const CAJA_AHORRO = await getMovimientosPorDia('CAJA_AHORRO', db);
    const ARQ = await getMovimientosPorDia('ARQ', db);
    const blueVenta = await getBlueVentaHoy(db);
    return calcularAvisos(
        { cargos, gastosFijos, movimientos: { CUENTA, CAJA_AHORRO, ARQ }, blueVenta },
        hoyEnArgentina()
    );
}

const MAX_RESUELTOS = 30;

export async function getAvisosResueltos(): Promise<AvisoResuelto[]> {
    const { rows } = await pool.query(
        `SELECT id, titulo, detalle, abierto_at, resuelto_at FROM avisos
         WHERE resuelto_at IS NOT NULL
         ORDER BY resuelto_at DESC, id
         LIMIT $1`,
        [MAX_RESUELTOS]
    );
    return rows.map((r) => ({
        id: r.id,
        titulo: r.titulo,
        detalle: r.detalle,
        abiertoAt: r.abierto_at,
        resueltoAt: r.resuelto_at,
    }));
}
