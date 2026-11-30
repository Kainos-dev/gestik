// Calendario de pagos de un gasto fijo (lógica pura, sin base de datos). Lo
// usan el cron, los totales del mes, la tabla y el formulario, así que no
// pueden dar resultados distintos.
import { cobroIncluido } from '@/features/services/calendario';
import { calcularProximoVencimiento } from '@/features/services/services';
import { desactivadoEn, type PeriodoDesactivado } from '@/features/vigencia/periodos';
import { dateToSqlDateString } from '@/lib/utils';
import type { FrecuenciaGasto } from './types';

export interface ReglaDePago {
    fechaInicio: Date;
    frecuencia: FrecuenciaGasto;
}

export interface CalendarioGastoFijo extends ReglaDePago {
    proximoVencimiento: Date | null; // lo guardado en la base
    fechaFin: string | null; // "YYYY-MM-DD", último día (inclusive)
    periodos: PeriodoDesactivado[]; // sus pagos no se generan ni se proyectan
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

function seGenera(pago: Date, gasto: Pick<CalendarioGastoFijo, 'fechaFin' | 'periodos'>): boolean {
    return cobroIncluido(pago, gasto.fechaFin) && !desactivadoEn(gasto.periodos, dateToSqlDateString(pago));
}

/**
 * Próximo pago a generar: el primero pendiente que no cae en un período
 * desactivado. null si no hay (termina antes o sigue desactivado).
 */
export function proximoPago(gasto: CalendarioGastoFijo): Date | null {
    let pago = new Date(gasto.proximoVencimiento ?? gasto.fechaInicio);
    for (let i = 0; i < MAX_PAGOS && cobroIncluido(pago, gasto.fechaFin); i++) {
        if (seGenera(pago, gasto)) return pago;
        pago = siguientePago(pago, gasto);
    }
    return null;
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

// Todos los pagos programados, desde el inicio y pasando por el próximo guardado.
function* pagosProgramados(gasto: CalendarioGastoFijo): Generator<Date> {
    const proximo = new Date(gasto.proximoVencimiento ?? gasto.fechaInicio);
    let pago = new Date(gasto.fechaInicio);
    for (let i = 0; i < MAX_PAGOS; i++) {
        yield pago;
        const siguiente = siguientePago(pago, gasto);
        pago = pago < proximo && siguiente > proximo ? proximo : siguiente;
    }
}

/**
 * ¿El gasto cuenta en los totales del mes que empieza en "inicioMes"? Tiene que
 * haber empezado y no haber terminado (ver quedanPagosDesde). Si estuvo
 * desactivado, cuenta si su pago de ese mes quedó fuera del período (pagar el
 * 1/1 y desactivarlo el 15/1 cuenta en enero y no en febrero). Uno anual
 * cuenta mientras le quede algún pago que se vaya a generar.
 */
export function cuentaEnMes(gasto: CalendarioGastoFijo, inicioMes: Date): boolean {
    const mesSiguiente = new Date(Date.UTC(inicioMes.getUTCFullYear(), inicioMes.getUTCMonth() + 1, 1));
    if (new Date(gasto.fechaInicio) >= mesSiguiente || !quedanPagosDesde(gasto, inicioMes)) return false;
    if (gasto.periodos.length === 0) return true;

    let hayPagoEnElMes = false;
    for (const pago of pagosProgramados(gasto)) {
        if (pago < inicioMes) continue;
        if (gasto.frecuencia !== 'ANUAL') {
            if (pago >= mesSiguiente) break;
            hayPagoEnElMes = true;
        }
        if (seGenera(pago, gasto)) return true;
    }
    // Cada 30 días puede no haber pago en febrero: cuenta si el mes termina activo.
    if (gasto.frecuencia === 'ANUAL' || hayPagoEnElMes) return false;
    return !desactivadoEn(gasto.periodos, dateToSqlDateString(new Date(mesSiguiente.getTime() - 1)));
}

/**
 * proximo_vencimiento que le queda a un gasto fijo al editarlo. Sólo se
 * recalcula si cambió el ciclo (frecuencia o día de inicio): si no, queda el
 * guardado, que fue avanzando con cada gasto (pisarlo haría que el cron vuelva
 * a generar gastos ya pagados).
 */
export function proximoVencimientoAlEditar(
    actual: Pick<CalendarioGastoFijo, 'frecuencia' | 'fechaInicio' | 'proximoVencimiento'>,
    nuevo: ReglaDePago
): Date | null {
    const cambioCiclo =
        nuevo.frecuencia !== actual.frecuencia ||
        dateToSqlDateString(new Date(nuevo.fechaInicio)) !== dateToSqlDateString(new Date(actual.fechaInicio));
    return cambioCiclo
        ? siguientePago(new Date(nuevo.fechaInicio), nuevo)
        : actual.proximoVencimiento && new Date(actual.proximoVencimiento);
}

/**
 * Período que se agrega al reabrir uno que había terminado en "fechaFin": del
 * día siguiente hasta hoy no estuvo vigente. Lo que faltaba generar hasta su
 * finalización queda afuera, así que el cron lo sigue registrando.
 */
export function periodoSinVigencia(fechaFin: string, hoy: string): PeriodoDesactivado {
    const desde = new Date(`${fechaFin}T00:00:00Z`);
    desde.setUTCDate(desde.getUTCDate() + 1);
    return { desde: dateToSqlDateString(desde), hasta: hoy };
}

/**
 * Próximas fechas de pago ("YYYY-MM-DD"), sin las de períodos desactivados. No
 * aplica fechaFin: en el calendario es justamente lo que se está eligiendo.
 */
export function fechasDePago(
    regla: ReglaDePago,
    proximoVencimiento: Date | null,
    cantidad = 120,
    periodos: PeriodoDesactivado[] = []
): string[] {
    const fechas: string[] = [];
    let proximo = proximoVencimiento;
    while (fechas.length < cantidad) {
        const pago = proximoPago({ ...regla, proximoVencimiento: proximo, fechaFin: null, periodos });
        if (!pago) break;
        fechas.push(dateToSqlDateString(pago));
        proximo = siguientePago(pago, regla);
    }
    return fechas;
}
