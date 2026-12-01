// Cuánto se puede pagar en dólares con ARQ y de qué saldo sale cada pago (lógica
// pura, sin base de datos). La usan Balance Mensual, Avisos y el registro de
// Gastos Fijos, así que no pueden dar resultados distintos.
//
// ARQ convierte los pesos que hagan falta en el momento de pagar un servicio en
// dólares: con 0 USDC también puede pagar. La cotización es siempre el dólar
// cripto VENTA (lo que cuesta comprar cada dólar), nunca el blue. Es una
// estimación: no son dólares comprados y no incluye comisiones de ARQ, porque
// no hay ninguna configurada.

import type { CotizacionCripto } from '@/lib/cotizacion-cripto';

// Con una cotización más vieja que esto no se afirma que ARQ alcanza ni se
// registra una conversión.
export const DIAS_COTIZACION_VALIDA = 3;

export function cotizacionSirvePara(
    cotizacion: Pick<CotizacionCripto, 'venta' | 'actualizadaAt'> | null,
    dia: string
): boolean {
    if (!cotizacion || !(cotizacion.venta > 0)) return false;
    const limite = new Date(`${dia}T00:00:00Z`);
    limite.setUTCDate(limite.getUTCDate() - DIAS_COTIZACION_VALIDA);
    return cotizacion.actualizadaAt.slice(0, 10) >= limite.toISOString().slice(0, 10);
}

export interface SaldoArq {
    ars: number;
    usdc: number;
}

const esValida = (venta: number | null): venta is number => venta !== null && venta > 0 && !Number.isNaN(venta);

/**
 * Pesos que quedan después de cubrir con ellos los dólares que falten. Si es
 * negativo, ARQ no alcanza. Los USDC no cubren gastos en pesos: ARQ sólo
 * convierte de pesos a dólares. null = hay que convertir y no hay cotización.
 */
export function pesosLibresArq({ ars, usdc }: SaldoArq, venta: number | null): number | null {
    if (usdc >= 0) return ars;
    return esValida(venta) ? Math.round((ars + usdc * venta) * 100) / 100 : null;
}

/**
 * Capacidad de pago en dólares: USDC + pesos / cripto venta. Es el mismo dinero
 * visto en dólares, no se suma a los saldos. null = hay pesos y falta la cotización.
 */
export function capacidadArqUsd({ ars, usdc }: SaldoArq, venta: number | null): number | null {
    if (ars === 0) return usdc;
    return esValida(venta) ? usdc + ars / venta : null;
}

/**
 * USDC que se pueden usar en un pago de "dia" sin dejar en negativo ese día ni
 * ninguno posterior: si el pago se registra tarde, no toca USDC que ya se
 * usaron después.
 */
export function usdcDisponibles(dias: { moneda: string; fecha: string; total: number | null }[], dia: string): number {
    let saldo = 0;
    let disponibles = Infinity;
    const deUsdc = dias.filter((d) => d.moneda === 'USDC').sort((a, b) => a.fecha.localeCompare(b.fecha));
    for (const { fecha, total } of deUsdc) {
        if (fecha > dia) disponibles = Math.min(disponibles, saldo);
        saldo = Math.round((saldo + (total ?? 0)) * 1e6) / 1e6;
    }
    return Math.max(0, Math.min(disponibles, saldo));
}

export interface ConversionArq {
    usdc: number; // lo que sale de los USDC
    ars: number; // los pesos que cubren el resto
}

/**
 * Reparte un pago en dólares: primero los USDC que haya y, sólo lo que falte,
 * pesos a la cotización cripto venta. Usar primero los USDC es una regla
 * PROVISIONAL de Gestik: no está confirmado en qué orden los usa ARQ. Cada dólar sale de un único lado. null =
 * alcanza con los USDC, no hay nada que convertir. Es una estimación.
 */
export function repartirPagoArq(monto: number, usdc: number, venta: number): ConversionArq | null {
    const deUsdc = Math.min(monto, Math.max(0, usdc));
    // En enteros (millonésimas de dólar × diezmilésimas de peso), para redondear
    // al centavo igual que Postgres.
    const resto = BigInt(Math.round((monto - deUsdc) * 1e6));
    const ars = Number((resto * BigInt(Math.round(venta * 1e4)) + BigInt(5e7)) / BigInt(1e8)) / 100;
    return ars > 0 ? { usdc: Math.round(deUsdc * 1e6) / 1e6, ars } : null;
}

/** Para mostrar: en centavos y para abajo, así nunca muestra más de lo que hay. */
export function redondearCapacidad(usd: number): number {
    // Primero a 6 decimales, para que 0,29 no termine en 0,28 por la coma flotante.
    return Math.floor(Math.round(usd * 1e6) / 1e4) / 100;
}
