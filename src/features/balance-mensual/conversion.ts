// De qué saldos de ARQ sale un pago en dólares. La usan todos los pagos en USD
// desde ARQ: gastos (fijos y sueltos), retiros en USDC y reposiciones.
import type { PoolClient } from 'pg';
import { repartirPagoArq, usdcDisponibles, type ConversionArq } from './arq';
import { getMovimientosPorDia } from './queries';
import { leerCotizacionArqDelDia } from '@/lib/cotizacion-cripto';
import { dateToSqlDateString } from '@/lib/utils';

export const SIN_COTIZACION_ARQ =
    'No hay una cotización cripto reciente para calcular cuántos pesos convierte ARQ: no se registró ni se descontó nada. Probá de nuevo más tarde.';

export const esSinCotizacionArq = (error: unknown) => error instanceof Error && error.message === SIN_COTIZACION_ARQ;

export type ConversionConCotizacion = ConversionArq & { cotizacion: { venta: number; actualizadaAt: string } };

/**
 * Los USDC que haya y, sólo por lo que falte, pesos a la cotización cripto venta
 * (el orden es una regla provisional, ver repartirPagoArq). Es una estimación
 * (Gestik no ve los movimientos de ARQ) y no registra ninguna compra de USDC.
 * null = alcanzan los USDC. El bloqueo hace que dos débitos simultáneos no
 * cuenten con los mismos. Tira si hay que convertir y no hay cotización. Antes
 * de abrir la transacción hay que llamar a obtenerCotizacionCripto.
 */
export async function conversionDeArq(
    client: PoolClient,
    pago: { monto: number; fecha: Date }
): Promise<ConversionConCotizacion | null> {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('gestik:arq'))`);
    const dia = dateToSqlDateString(pago.fecha);
    const usdc = usdcDisponibles((await getMovimientosPorDia('ARQ', client)) ?? [], dia);
    if (usdc >= pago.monto) return null;
    const cotizacion = await leerCotizacionArqDelDia(client, dia);
    if (!cotizacion) throw new Error(SIN_COTIZACION_ARQ);
    const reparto = repartirPagoArq(pago.monto, usdc, cotizacion.venta);
    return reparto && { ...reparto, cotizacion };
}

/** Las cuatro columnas arq_* en el orden en que se guardan. */
export const columnasDeConversion = (c: ConversionConCotizacion | null) => [
    c?.usdc ?? null,
    c?.ars ?? null,
    c?.cotizacion.venta ?? null,
    c?.cotizacion.actualizadaAt ?? null,
];
