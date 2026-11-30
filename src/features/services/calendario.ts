// src/features/services/calendario.ts
// Calendario de cobros de un servicio (lógica pura, sin base de datos). Es la
// ÚNICA fuente de las fechas de cobro: la usan la renovación (cron y botón),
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
    cobrarDesde: string | null; // "YYYY-MM-DD", última reactivación: nada anterior se cobra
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
        (servicio.cobrarDesde !== null && dateToSqlDateString(fecha) < servicio.cobrarDesde);
    for (let i = 0; cobro && yaPaso(cobro); i++) {
        if (i >= MAX_SALTOS) return null;
        cobro = siguienteCobro(cobro, servicio);
    }
    return cobro && cobroIncluido(cobro, servicio.fechaFin) ? cobro : null;
}

/**
 * proximo_vencimiento que le queda a un servicio al editarlo. Si no cambió el
 * ciclo queda como está (puede haber avanzado por renovaciones). Si cambió, es
 * el primer cobro del ciclo nuevo posterior a sus cargos: no rellena meses
 * viejos ni repite uno ya generado.
 */
export function proximoVencimientoAlEditar(
    actual: Omit<CalendarioServicio, 'fechaFin' | 'cobrarDesde'>,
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
            cobro = siguienteCobro(cobro, servicio);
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
 * Estado a mostrar: pasada su fecha de finalización un servicio está
 * FINALIZADO. Se calcula, no se guarda; el último día todavía es de servicio.
 */
export function estadoEfectivo(
    estado: EstadoServicio,
    fechaFin: string | null,
    hoy: string = hoyEnArgentina()
): EstadoServicio {
    return fechaFin && fechaFin < hoy ? 'FINALIZADO' : estado;
}

interface EstadoConFechas {
    estado: EstadoServicio;
    fechaFin: string | null;
}

/**
 * ¿Esta edición reactiva el servicio? Sí si estaba pausado o finalizado (a mano
 * o porque pasó su fecha de finalización) y vuelve a quedar activo.
 */
export function seReactiva(
    actual: EstadoConFechas,
    nuevo: EstadoConFechas,
    hoy: string = hoyEnArgentina()
): boolean {
    return (
        estadoEfectivo(actual.estado, actual.fechaFin, hoy) !== 'ACTIVO' &&
        estadoEfectivo(nuevo.estado, nuevo.fechaFin, hoy) === 'ACTIVO'
    );
}
