// Qué falta pagar y qué se va a debitar de un gasto fijo (lógica pura, sin base
// de datos). Lo usan Gastos Fijos, Avisos y Gestión General, así que no pueden
// dar resultados distintos.
import { dateToSqlDateString } from '@/lib/utils';
import { proximoPago, siguientePago } from './calendario';
import { montoDelPago, numeroDeCuota } from './cuotas';
import type { Moneda } from '@/lib/moneda';
import type { GastoFijo } from './types';

export interface PagoProgramado {
    vencimiento: string; // "YYYY-MM-DD"
    monto: number;
    moneda: Moneda;
    numeroCuota: number | null;
}

type GastoConVencimientos = Pick<
    GastoFijo,
    | 'estado'
    | 'modalidadPago'
    | 'vencimientos'
    | 'fechaInicio'
    | 'frecuencia'
    | 'proximoVencimiento'
    | 'fechaFin'
    | 'periodos'
    | 'monto'
    | 'moneda'
    | 'montoTotal'
    | 'cuotas'
>;

// Pagos que el cron todavía no procesó, en orden y de a uno: puede no tener fin.
// Saltea las fechas que ya tienen un vencimiento creado: el cron tampoco las repite.
function* programados(gasto: GastoConVencimientos): Generator<PagoProgramado> {
    if (gasto.estado !== 'ACTIVO') return;
    const creados = new Set(gasto.vencimientos.map((v) => v.vencimiento));
    let { proximoVencimiento } = gasto;
    for (;;) {
        const pago = proximoPago({ ...gasto, proximoVencimiento });
        if (!pago) return;
        const vencimiento = dateToSqlDateString(pago);
        if (!creados.has(vencimiento)) {
            yield {
                vencimiento,
                monto: montoDelPago(gasto, pago),
                moneda: gasto.moneda,
                numeroCuota: gasto.cuotas ? numeroDeCuota(gasto.fechaInicio, pago) : null,
            };
        }
        proximoVencimiento = siguientePago(pago, gasto);
    }
}

function primerProgramadoDespuesDe(gasto: GastoConVencimientos, dia: string): PagoProgramado | null {
    for (const pago of programados(gasto)) if (pago.vencimiento > dia) return pago;
    return null;
}

/** Pagos que el cron todavía no procesó, hasta "hasta" (inclusive), sea cual sea la modalidad. */
export function pagosSinGenerar(gasto: GastoConVencimientos, hasta: string): PagoProgramado[] {
    const pagos: PagoProgramado[] = [];
    for (const pago of programados(gasto)) {
        if (pago.vencimiento > hasta) break;
        pagos.push(pago);
    }
    return pagos;
}

/**
 * Pagos manuales sin hacer después de "dia": los vencimientos ya creados o, si
 * no hay, sólo el próximo de la programación.
 */
export function pagosPosteriores(gasto: GastoConVencimientos, dia: string): PagoProgramado[] {
    const creados = gasto.vencimientos
        .filter((v) => v.estado === 'PENDIENTE' && v.vencimiento > dia)
        .map(({ vencimiento, monto, moneda, numeroCuota }) => ({ vencimiento, monto, moneda, numeroCuota }));
    if (creados.length > 0) return creados;
    const proximo = gasto.modalidadPago === 'MANUAL' ? primerProgramadoDespuesDe(gasto, dia) : null;
    return proximo ? [proximo] : [];
}

/**
 * ¿registrarPagoManual aceptaría hoy ese pago? Los ya creados o vencidos y,
 * por adelantado, sólo el próximo de la programación.
 */
export function sePuedePagar(gasto: GastoConVencimientos, vencimiento: string, hoy: string): boolean {
    return (
        vencimiento <= hoy ||
        gasto.vencimientos.some((v) => v.vencimiento === vencimiento && v.estado === 'PENDIENTE') ||
        primerProgramadoDespuesDe(gasto, hoy)?.vencimiento === vencimiento
    );
}

/**
 * Pagos manuales sin hacer, hasta "hasta" (inclusive): los vencimientos creados
 * que siguen pendientes (aunque el gasto fijo se haya desactivado, terminado o
 * pasado a automático) y, si es manual, los que el cron todavía no creó. Así un
 * vencimiento no depende de que el cron haya corrido.
 */
export function pagosPendientes(gasto: GastoConVencimientos, hasta: string): PagoProgramado[] {
    const creados = gasto.vencimientos
        .filter((v) => v.estado === 'PENDIENTE' && v.vencimiento <= hasta)
        .map(({ vencimiento, monto, moneda, numeroCuota }) => ({ vencimiento, monto, moneda, numeroCuota }));
    const sinCrear = gasto.modalidadPago === 'MANUAL' ? pagosSinGenerar(gasto, hasta) : [];
    return [...creados, ...sinCrear].sort((a, b) => a.vencimiento.localeCompare(b.vencimiento));
}

/** Débitos automáticos que faltan registrar, hasta "hasta" (inclusive). */
export function debitosPendientes(gasto: GastoConVencimientos, hasta: string): PagoProgramado[] {
    return gasto.modalidadPago === 'AUTOMATICO' ? pagosSinGenerar(gasto, hasta) : [];
}

/** Lo que se puede pagar hoy: lo pendiente o, si no hay nada, el próximo vencimiento (adelantado). */
export function pagoARegistrar(gasto: GastoConVencimientos, hoy: string): PagoProgramado | null {
    const [pendiente] = pagosPendientes(gasto, hoy);
    if (pendiente) return pendiente;
    if (gasto.modalidadPago !== 'MANUAL' || gasto.estado !== 'ACTIVO') return null;
    const proximo = proximoPago(gasto);
    return proximo ? (pagosSinGenerar(gasto, dateToSqlDateString(proximo))[0] ?? null) : null;
}

/** Suma días a una fecha "YYYY-MM-DD". */
export function sumarDias(fecha: string, dias: number): string {
    const resultado = new Date(`${fecha}T00:00:00Z`);
    resultado.setUTCDate(resultado.getUTCDate() + dias);
    return dateToSqlDateString(resultado);
}
