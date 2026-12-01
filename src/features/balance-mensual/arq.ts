// Cuánto se puede pagar en dólares con ARQ (lógica pura, sin base de datos). La
// usan Balance Mensual y Avisos, así que no pueden dar resultados distintos.
//
// ARQ convierte los pesos que hagan falta en el momento de pagar un servicio en
// dólares: con 0 USDC también puede pagar. La cotización es siempre el dólar
// cripto VENTA (lo que cuesta comprar cada dólar), nunca el blue. Es una
// estimación: no son dólares comprados y no incluye comisiones de ARQ, porque
// no hay ninguna configurada.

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

/** Para mostrar: en centavos y para abajo, así nunca muestra más de lo que hay. */
export function redondearCapacidad(usd: number): number {
    // Primero a 6 decimales, para que 0,29 no termine en 0,28 por la coma flotante.
    return Math.floor(Math.round(usd * 1e6) / 1e4) / 100;
}
