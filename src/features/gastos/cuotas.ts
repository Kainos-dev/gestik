// src/features/gastos/cuotas.ts
// Planes de cuotas de un gasto fijo (lógica pura, sin base de datos).
import { siguientePago } from './calendario';
import { dateToSqlDateString } from '@/lib/utils';

export const MIN_CUOTAS = 2;
export const MAX_CUOTAS = 120;

// Un plan es un compromiso, no algo que se pueda frenar un tiempo: todas las
// cuotas se registran en su fecha original hasta completar el total.
export const PLAN_NO_SE_DESACTIVA =
    'Un plan de cuotas no se puede desactivar: las cuotas que faltan siguen siendo obligaciones pendientes y se registran en su fecha original hasta completar el total. Si una cuota está mal, corregila o anulala en Historial de Gastos. Si el plan todavía no tiene cuotas registradas, podés eliminarlo.';

/**
 * Importe de la cuota "numero" (desde 1). Se calcula en centavos: los que
 * sobran de la división van de a uno a las primeras cuotas, así la suma de
 * todas da exactamente el total (100 en 3 → 33,34 + 33,33 + 33,33).
 */
export function importeCuota(montoTotal: number, cuotas: number, numero: number): number {
    const centavos = Math.round(montoTotal * 100);
    return (Math.floor(centavos / cuotas) + (numero <= centavos % cuotas ? 1 : 0)) / 100;
}

/** Fechas de todas las cuotas ("YYYY-MM-DD"): una por mes desde la primera. */
export function fechasDeCuotas(primera: Date, cuotas: number): string[] {
    const regla = { fechaInicio: primera, frecuencia: 'MENSUAL' as const };
    const fechas: string[] = [];
    for (let pago = new Date(primera); fechas.length < cuotas; pago = siguientePago(pago, regla)) {
        fechas.push(dateToSqlDateString(pago));
    }
    return fechas;
}

/** Qué cuota (desde 1) corresponde al mes de "fecha": hay exactamente una por mes. */
export function numeroDeCuota(primera: Date, fecha: Date): number {
    const a = new Date(primera);
    const b = new Date(fecha);
    return (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + b.getUTCMonth() - a.getUTCMonth() + 1;
}

/** ¿El plan ya tiene alguna cuota registrada, anulada o con su vencimiento creado? Entonces no cambia ni se elimina. */
export function tieneCuotasGeneradas(gasto: {
    cuotasPagadas: number;
    cuotasAnuladas: number;
    vencimientos: { numeroCuota: number | null }[];
}): boolean {
    return (
        gasto.cuotasPagadas + gasto.cuotasAnuladas > 0 || gasto.vencimientos.some((v) => v.numeroCuota !== null)
    );
}

/** Lo que se paga en "fecha": la cuota de ese mes o, si no es un plan, el monto de siempre. */
export function montoDelPago(
    gasto: { monto: number; montoTotal: number | null; cuotas: number | null; fechaInicio: Date },
    fecha: Date
): number {
    if (gasto.cuotas === null || gasto.montoTotal === null) return gasto.monto;
    return importeCuota(gasto.montoTotal, gasto.cuotas, numeroDeCuota(gasto.fechaInicio, fecha));
}
