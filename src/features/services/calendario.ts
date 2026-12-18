// src/features/services/calendario.ts
// Calendario de cobros de un servicio (lógica pura, sin base de datos). Es la
// ÚNICA fuente de las fechas de cobro: la usan la renovación automática (cron),
// la proyección de Balance Mensual, la tabla de Servicios y el calendario del
// formulario, así que no pueden dar resultados distintos.
//
// Regla: cada período se cobra el día en que empieza, y un servicio recurrente
// tiene como mucho un cobro por mes. Un mes que ya tiene un cargo está
// cubierto, aunque ese cargo se haya generado con las modalidades viejas (en la
// vieja "pospago", el período de noviembre vencía el 1/12: ése es el cobro de
// diciembre).
import { calcularProximoVencimiento, ultimoDiaDelMes } from './services';
import type { EstadoServicio, FrecuenciaServicio } from './types';
import { desactivadoEn, type PeriodoDesactivado } from '@/features/vigencia/periodos';
import { dateToSqlDateString } from '@/lib/utils';

export interface ReglaDeCobro {
    fechaInicio: Date;
    frecuencia: FrecuenciaServicio;
    venceFinDeMes: boolean;
}

export interface CalendarioServicio extends ReglaDeCobro {
    proximoVencimiento: Date | null; // lo guardado en la base
    ultimoVencimiento: Date | null; // el vencimiento más nuevo entre sus cargos
    fechaFin: string | null; // "YYYY-MM-DD", último día de servicio (inclusive)
    // "YYYY-MM-DD": nada anterior se cobra. Se guarda al reabrir un servicio que
    // había terminado por su fecha (y en las reactivaciones de antes de los períodos).
    cobrarDesde: string | null;
    periodos: PeriodoDesactivado[]; // sus cobros no se generan ni se proyectan
}

const MAX_SALTOS = 600;

const mesDe = (fecha: Date) => fecha.getUTCFullYear() * 12 + fecha.getUTCMonth();

export function primerCobro({ fechaInicio, frecuencia, venceFinDeMes }: ReglaDeCobro): Date {
    const inicio = new Date(fechaInicio);
    if (frecuencia === 'UNICO' || !venceFinDeMes) return inicio;
    return ultimoDiaDelMes(inicio.getUTCFullYear(), inicio.getUTCMonth());
}

export function siguienteCobro(cobro: Date, regla: ReglaDeCobro): Date | null {
    return calcularProximoVencimiento(
        cobro,
        regla.frecuencia,
        regla.venceFinDeMes,
        new Date(regla.fechaInicio).getUTCDate()
    );
}

/** Como siguienteCobro, pero salteando los que caen en un período desactivado. */
export function siguienteCobroVigente(
    cobro: Date,
    servicio: ReglaDeCobro & { periodos: PeriodoDesactivado[] }
): Date | null {
    return saltear(siguienteCobro(cobro, servicio), servicio, (fecha) =>
        desactivadoEn(servicio.periodos, dateToSqlDateString(fecha))
    );
}

// Primer cobro desde "cobro" que no haya que omitir (null si no queda ninguno,
// por ejemplo porque sigue desactivado).
function saltear(cobro: Date | null, regla: ReglaDeCobro, omitir: (fecha: Date) => boolean): Date | null {
    for (let i = 0; cobro && omitir(cobro); i++) {
        if (i >= MAX_SALTOS) return null;
        cobro = siguienteCobro(cobro, regla);
    }
    return cobro;
}

/**
 * Inicio del período que se cobra en "cobro" para un servicio que cobra al
 * finalizar: un ciclo antes, en el día de la fecha de inicio (o el último del
 * mes si no existe).
 */
export function periodoQueTermina(
    cobro: Date,
    { fechaInicio, frecuencia }: Pick<ReglaDeCobro, 'fechaInicio' | 'frecuencia'>
): Date {
    const año = cobro.getUTCFullYear() - (frecuencia === 'ANUAL' ? 1 : 0);
    const mes = cobro.getUTCMonth() - (frecuencia === 'MENSUAL' ? 1 : 0);
    const dia = Math.min(new Date(fechaInicio).getUTCDate(), ultimoDiaDelMes(año, mes).getUTCDate());
    return new Date(Date.UTC(año, mes, dia));
}

/** ¿El cobro de esa fecha entra antes de que termine el servicio? (inclusive) */
export function cobroIncluido(cobro: Date, fechaFin: string | null): boolean {
    return !fechaFin || dateToSqlDateString(cobro) <= fechaFin;
}

/**
 * Próximo cobro que todavía no tiene cargo, o null si no hay (servicio único o
 * que termina antes). Nunca depende de los pagos.
 */
export function proximoCobroSinCargo(servicio: CalendarioServicio): Date | null {
    if (servicio.frecuencia === 'UNICO') return null;
    const ultimo = servicio.ultimoVencimiento ? new Date(servicio.ultimoVencimiento) : null;
    const primero = primerCobro(servicio);
    let cobro: Date | null = servicio.proximoVencimiento ? new Date(servicio.proximoVencimiento) : primero;

    // El servicio se reinició con otra fecha de inicio y ese primer cobro nunca
    // se generó: editarlo dejaba proximo_vencimiento un período más adelante.
    if (primero < cobro && (!ultimo || mesDe(ultimo) < mesDe(primero))) cobro = primero;

    const yaPaso = (fecha: Date) =>
        (ultimo !== null && mesDe(fecha) <= mesDe(ultimo)) ||
        (servicio.cobrarDesde !== null && dateToSqlDateString(fecha) < servicio.cobrarDesde) ||
        desactivadoEn(servicio.periodos, dateToSqlDateString(fecha));
    cobro = saltear(cobro, servicio, yaPaso);
    return cobro && cobroIncluido(cobro, servicio.fechaFin) ? cobro : null;
}

/**
 * Cobros que todavía no tienen cargo (el cron lo crea el mismo día): todos los
 * que caen hasta "hasta" (inclusive) y el primero posterior.
 */
export function cobrosSinCargo(
    servicio: CalendarioServicio,
    hasta: string
): { hasta: string[]; siguiente: string | null } {
    const fechas: string[] = [];
    let cobro = proximoCobroSinCargo(servicio);
    for (let i = 0; cobro && i < MAX_SALTOS && cobroIncluido(cobro, servicio.fechaFin); i++) {
        const dia = dateToSqlDateString(cobro);
        if (dia > hasta) return { hasta: fechas, siguiente: dia };
        fechas.push(dia);
        cobro = siguienteCobroVigente(cobro, servicio);
    }
    return { hasta: fechas, siguiente: null };
}

/**
 * Día ("YYYY-MM-DD") en que empieza el período propio de un cargo. Un cargo es
 * el cobro del mes en que vence: su período empieza ese día, salvo el primero
 * de uno "a fin de mes", que empieza en "periodo" (mismo mes) y vence después.
 * Si vence en otro mes es de la vieja "pospago" (ver arriba). Lo usan las
 * tablas de Servicios y de Cargos.
 */
export function inicioPeriodoDelCargo(
    { periodo, vencimiento }: { periodo: string; vencimiento: string },
    cobraAlFinalizar = false
): string {
    if (cobraAlFinalizar) return periodo;
    return periodo.slice(0, 7) === vencimiento.slice(0, 7) ? periodo : vencimiento;
}

/**
 * Día ("YYYY-MM-DD") en que empezó el período que está en curso "hoy", o null
 * si es un servicio único o todavía no empezó. Sale de los cargos reales y,
 * después del último, de la misma programación con la que se generan: no
 * cambia si el cron se atrasa ni si se quita un cargo. Tampoco por los días
 * desactivados, que no mueven la programación.
 */
export function inicioPeriodoActual(
    servicio: CalendarioServicio,
    cargos: { periodo: string; vencimiento: string }[],
    hoy: string = hoyEnArgentina()
): string | null {
    const inicio = dateToSqlDateString(new Date(servicio.fechaInicio));
    if (servicio.frecuencia === 'UNICO' || inicio > hoy) return null;

    const inicios = cargos.map((c) => inicioPeriodoDelCargo(c));
    let sinCargo = proximoCobroSinCargo({ ...servicio, fechaFin: null, cobrarDesde: null, periodos: [] });
    for (let i = 0; sinCargo && i < MAX_SALTOS && dateToSqlDateString(sinCargo) <= hoy; i++) {
        inicios.push(dateToSqlDateString(sinCargo));
        sinCargo = siguienteCobro(sinCargo, servicio);
    }

    // Los anteriores a "inicio" son de antes de que se reiniciara con otra fecha.
    return inicios.reduce((max, dia) => (dia <= hoy && dia > max ? dia : max), inicio);
}

/**
 * proximo_vencimiento que le queda a un servicio al editarlo. Si no cambió el
 * ciclo queda como está (puede haber avanzado por renovaciones). Si cambió, es
 * el primer cobro del ciclo nuevo posterior a sus cargos: no rellena meses
 * viejos ni repite uno ya generado.
 */
export function proximoVencimientoAlEditar(
    actual: Omit<CalendarioServicio, 'fechaFin' | 'cobrarDesde' | 'periodos'>,
    nuevo: ReglaDeCobro
): Date | null {
    const cambioCiclo =
        nuevo.frecuencia !== actual.frecuencia ||
        dateToSqlDateString(new Date(nuevo.fechaInicio)) !== dateToSqlDateString(new Date(actual.fechaInicio));
    if (cambioCiclo) {
        return proximoCobroSinCargo({
            fechaInicio: nuevo.fechaInicio,
            frecuencia: nuevo.frecuencia,
            venceFinDeMes: nuevo.venceFinDeMes,
            proximoVencimiento: null,
            ultimoVencimiento: actual.ultimoVencimiento,
            fechaFin: null,
            cobrarDesde: null,
            periodos: [],
        });
    }
    if (!actual.proximoVencimiento) return null;
    const proximo = new Date(actual.proximoVencimiento);
    return nuevo.venceFinDeMes && !actual.venceFinDeMes
        ? ultimoDiaDelMes(proximo.getUTCFullYear(), proximo.getUTCMonth())
        : proximo;
}

/**
 * Fechas de cobro ("YYYY-MM-DD", en orden) para marcar en el calendario: los
 * cargos que ya existen más los próximos. No aplica fechaFin: es justamente lo
 * que se está eligiendo.
 */
export function fechasDeCobro(
    servicio: CalendarioServicio,
    vencimientosConCargo: string[] = [],
    cantidad = 120
): string[] {
    const fechas = new Set(vencimientosConCargo);
    if (servicio.frecuencia === 'UNICO') {
        if (fechas.size === 0) fechas.add(dateToSqlDateString(primerCobro(servicio)));
    } else {
        let cobro = proximoCobroSinCargo({ ...servicio, fechaFin: null });
        for (let i = 0; i < cantidad && cobro; i++) {
            fechas.add(dateToSqlDateString(cobro));
            cobro = siguienteCobroVigente(cobro, servicio);
        }
    }
    return [...fechas].sort();
}

/** Día de hoy en Argentina ("YYYY-MM-DD"), sin importar dónde corra el servidor. */
export function hoyEnArgentina(ahora: Date = new Date()): string {
    // Argentina es UTC-3 todo el año.
    return dateToSqlDateString(new Date(ahora.getTime() - 3 * 60 * 60 * 1000));
}

/**
 * Estado a mostrar de un servicio o gasto fijo. Se calcula, no se guarda:
 * FINALIZADO pasada su fecha de finalización (el último día todavía cuenta) y
 * PAUSADO ("Desactivado") durante un período desactivado. En los dos casos el
 * guardado sigue ACTIVO, para que el cron genere lo anterior que faltaba.
 */
export function estadoEfectivo(
    estado: EstadoServicio,
    fechaFin: string | null,
    hoy: string = hoyEnArgentina(),
    periodos: PeriodoDesactivado[] = []
): EstadoServicio {
    if (fechaFin && fechaFin < hoy) return 'FINALIZADO';
    return estado === 'ACTIVO' && desactivadoEn(periodos, hoy) ? 'PAUSADO' : estado;
}

interface EstadoConFechas {
    estado: EstadoServicio;
    fechaFin: string | null;
    periodos?: PeriodoDesactivado[];
}

/**
 * ¿Esta edición lo vuelve a dejar activo? Pasa al cambiar la fecha de
 * finalización de uno que ya había terminado (si no está además desactivado).
 */
export function seReactiva(
    actual: EstadoConFechas,
    nuevo: EstadoConFechas,
    hoy: string = hoyEnArgentina()
): boolean {
    return (
        estadoEfectivo(actual.estado, actual.fechaFin, hoy, actual.periodos) !== 'ACTIVO' &&
        estadoEfectivo(nuevo.estado, nuevo.fechaFin, hoy, nuevo.periodos) === 'ACTIVO'
    );
}
