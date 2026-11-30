// Calendario de pagos de un gasto fijo (lógica pura, sin base de datos). Lo
// usan el cron, "Registrar del mes", los totales del mes, la tabla y el
// formulario, así que no pueden dar resultados distintos.
import { cobroIncluido } from '@/features/services/calendario';
import { calcularProximoVencimiento } from '@/features/services/services';
import { dateToSqlDateString } from '@/lib/utils';
import type { FrecuenciaGasto } from './types';

export interface ReglaDePago {
    fechaInicio: Date;
    frecuencia: FrecuenciaGasto;
}

export interface CalendarioGastoFijo extends ReglaDePago {
    proximoVencimiento: Date | null; // lo guardado en la base
    fechaFin: string | null; // "YYYY-MM-DD", último día (inclusive)
}

const MAX_PAGOS = 600;

/**
 * Pago siguiente a "pago" (un gasto fijo siempre es recurrente). Todo en UTC,
 * igual que se guardan las fechas.
 *
 * MENSUAL y ANUAL: mismo día del mes (o año) siguiente, como en Servicios. Si
 * ese mes no lo tiene se usa su último día y después se vuelve al de inicio
 * (31/01 → 28/02 → 31/03; 29/02 → 28/02 → … → 29/02 en el próximo bisiesto).
 * MENSUAL_30_DIAS: 30 días exactos, para planes que facturan por ciclo fijo.
 */
export function siguientePago(pago: Date, { fechaInicio, frecuencia }: ReglaDePago): Date {
    if (frecuencia === 'MENSUAL_30_DIAS') {
        const siguiente = new Date(pago);
        siguiente.setUTCDate(siguiente.getUTCDate() + 30);
        return siguiente;
    }
    // Sólo es null para los servicios de frecuencia única.
    return calcularProximoVencimiento(pago, frecuencia, false, new Date(fechaInicio).getUTCDate())!;
}

/** Próximo pago a generar, o null si cae después de la fecha de finalización. */
export function proximoPago(gasto: CalendarioGastoFijo): Date | null {
    const pago = new Date(gasto.proximoVencimiento ?? gasto.fechaInicio);
    return cobroIncluido(pago, gasto.fechaFin) ? pago : null;
}

/**
 * ¿Le queda algún pago (hecho o por hacer) entre "desde" y su finalización?
 * Sin fecha de finalización, siempre. Con "desde" = primer día de un mes dice
 * si el gasto sigue contando en ese mes: el último que cuenta es el de su
 * último pago, sea mensual, cada 30 días o anual.
 */
export function quedanPagosDesde(gasto: ReglaDePago & { fechaFin: string | null }, desde: Date): boolean {
    if (!gasto.fechaFin) return true;
    let pago = new Date(gasto.fechaInicio);
    for (let i = 0; i < MAX_PAGOS && cobroIncluido(pago, gasto.fechaFin); i++) {
        if (pago >= desde) return true;
        pago = siguientePago(pago, gasto);
    }
    return false;
}

/**
 * ¿Esta edición vuelve a abrir un gasto fijo que ya había terminado por su
 * fecha? (la fecha anterior ya pasó y la nueva es posterior, o no hay)
 */
export function seReabre(finActual: string | null, finNuevo: string | null, hoy: string): boolean {
    return finActual !== null && finActual < hoy && (finNuevo === null || finNuevo > finActual);
}

/**
 * proximo_vencimiento que le queda a un gasto fijo al editarlo. Sólo se
 * recalcula si cambió el ciclo (frecuencia o día de inicio): si no, queda el
 * guardado, que fue avanzando con cada gasto (pisarlo haría que el cron vuelva
 * a generar gastos ya pagados). Si se reabre uno que ya había terminado,
 * saltea todo lo anterior a hoy: en esos períodos no estuvo vigente.
 */
export function proximoVencimientoAlEditar(
    actual: CalendarioGastoFijo,
    nuevo: ReglaDePago & { fechaFin: string | null },
    hoy: string
): Date | null {
    const cambioCiclo =
        nuevo.frecuencia !== actual.frecuencia ||
        dateToSqlDateString(new Date(nuevo.fechaInicio)) !== dateToSqlDateString(new Date(actual.fechaInicio));
    let proximo = cambioCiclo
        ? siguientePago(new Date(nuevo.fechaInicio), nuevo)
        : actual.proximoVencimiento && new Date(actual.proximoVencimiento);

    if (seReabre(actual.fechaFin, nuevo.fechaFin, hoy)) {
        proximo ??= new Date(nuevo.fechaInicio);
        for (let i = 0; i < MAX_PAGOS && dateToSqlDateString(proximo) < hoy; i++) proximo = siguientePago(proximo, nuevo);
    }
    return proximo;
}

/** Próximas fechas de pago ("YYYY-MM-DD") para marcar en el calendario, sin aplicar fechaFin. */
export function fechasDePago(regla: ReglaDePago, proximoVencimiento: Date | null, cantidad = 120): string[] {
    const fechas: string[] = [];
    let pago = new Date(proximoVencimiento ?? regla.fechaInicio);
    for (let i = 0; i < cantidad; i++) {
        fechas.push(dateToSqlDateString(pago));
        pago = siguientePago(pago, regla);
    }
    return fechas;
}
