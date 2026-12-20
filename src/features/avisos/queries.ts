import { cache } from 'react';
import { pool, type Consultable } from '@/lib/db';
import { getCotizacionCriptoDelRequest, type CotizacionCripto } from '@/lib/cotizacion-cripto';
import { sqlCotizacionBlueVenta } from '@/lib/cotizacion-dolar';
import { getMovimientosPorDia } from '@/features/balance-mensual/queries';
import { getCargos, getCargosDelRequest } from '@/features/cargos/queries';
import { getGastosFijos, getGastosFijosDelRequest } from '@/features/gastos/queries';
import { hoyEnArgentina } from '@/features/services/calendario';
import { getServicios, getServiciosDelRequest } from '@/features/services/queries';
import { getIngresosExtraordinarios, getIngresosExtraordinariosDelRequest } from '@/features/ingresos-extraordinarios/queries';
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
    const [cargos, servicios, ingresosExtraordinarios, gastosFijos, CUENTA, CAJA_AHORRO, AHORRO, ARQ, blueVenta, cripto] = await Promise.all([
        getCargosDelRequest(),
        getServiciosDelRequest(),
        getIngresosExtraordinariosDelRequest(),
        getGastosFijosDelRequest(),
        getMovimientosPorDia('CUENTA'),
        getMovimientosPorDia('CAJA_AHORRO'),
        getMovimientosPorDia('AHORRO'),
        getMovimientosPorDia('ARQ'),
        getBlueVentaHoy(),
        getCotizacionCriptoDelRequest(), // la misma que muestran Balance Mensual y Gastos Fijos
    ]);
    const datos: DatosAvisos = {
        cargos,
        servicios,
        ingresosExtraordinarios,
        gastosFijos,
        movimientos: { CUENTA, CAJA_AHORRO, AHORRO, ARQ },
        blueVenta,
        cripto,
    };
    return calcularAvisos(datos, hoyEnArgentina(), ahora);
});

/**
 * Lo mismo dentro de una transacción: una consulta por vez, en esa conexión. La
 * cotización llega ya resuelta, para no consultar la API con la transacción abierta.
 */
export async function leerAvisos(db: Consultable, cripto: CotizacionCripto | null): Promise<Avisos> {
    const cargos = await getCargos(db);
    const servicios = await getServicios(db);
    const ingresosExtraordinarios = await getIngresosExtraordinarios(db);
    const gastosFijos = await getGastosFijos(db);
    const CUENTA = await getMovimientosPorDia('CUENTA', db);
    const CAJA_AHORRO = await getMovimientosPorDia('CAJA_AHORRO', db);
    const AHORRO = await getMovimientosPorDia('AHORRO', db);
    const ARQ = await getMovimientosPorDia('ARQ', db);
    const blueVenta = await getBlueVentaHoy(db);
    return calcularAvisos(
        { cargos, servicios, ingresosExtraordinarios, gastosFijos, movimientos: { CUENTA, CAJA_AHORRO, AHORRO, ARQ }, blueVenta, cripto },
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
