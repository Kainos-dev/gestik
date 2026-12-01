// src/features/cargos/services.ts
import type { Cargo, EstadoCargo } from './types';
import { TIPO_SERVICIO_LABELS } from '@/lib/constants';
import type { EstadoPagoServicio, EstadoServicio } from '@/features/services/types';
import { cobroIncluido, estadoEfectivo, hoyEnArgentina } from '@/features/services/calendario';
import { desactivadoEn, type PeriodoDesactivado } from '@/features/vigencia/periodos';
import { dateToSqlDateString } from '@/lib/utils';

/**
 * Un cargo sólo se quita a mano, y sólo si todavía no venció, no tiene nada
 * pagado, es el último del servicio (así no se mueve a qué cargo va cada pago)
 * y el servicio ya no lo necesita: no está activo, o el cargo cae en un período
 * desactivado o después de que termina. Si cae en un período desactivado se
 * puede quitar aunque haya vencido, mientras sea del mes en curso (los
 * anteriores ya tienen su reparto).
 */
export function puedeQuitarse(
    cargo: {
        vencimiento: Date;
        montoCubierto: number;
        esUltimo: boolean;
        servicioEstado: EstadoServicio;
        servicioFechaFin: string | null;
        servicioPeriodos: PeriodoDesactivado[];
    },
    hoy: string = hoyEnArgentina()
): boolean {
    const vencimiento = new Date(cargo.vencimiento);
    const dia = dateToSqlDateString(vencimiento);
    const desactivado = desactivadoEn(cargo.servicioPeriodos, dia);
    return (
        cargo.esUltimo &&
        cargo.montoCubierto === 0 &&
        (dia >= hoy || (desactivado && dia.slice(0, 7) === hoy.slice(0, 7))) &&
        (desactivado ||
            estadoEfectivo(cargo.servicioEstado, cargo.servicioFechaFin, hoy) !== 'ACTIVO' ||
            !cobroIncluido(vencimiento, cargo.servicioFechaFin))
    );
}

/**
 * Calcula el estado "real" a mostrar en la UI a partir de cuánto se cubrió
 * de un cargo (via pagos) y si ya pasó su vencimiento. PAGADO nunca cambia
 * por fecha; PENDIENTE/PARCIAL pasan a VENCIDO cuando "vencimiento" ya pasó.
 * "vencimiento" es el inicio del PRÓXIMO período (no el "periodo" del cargo
 * en sí) — así el cargo se mantiene PENDIENTE/PARCIAL durante todo su ciclo
 * de facturación y sólo se marca atrasado cuando arrancaría el siguiente.
 * "Hoy" es el día en Argentina, no el del servidor (Vercel corre en UTC): si no,
 * lo que vence hoy figuraría vencido desde las 21:00.
 */
export function calcularEstadoCargo(
    monto: number,
    montoCubierto: number,
    vencimiento: Date,
    hoy: string = hoyEnArgentina()
): EstadoCargo {
    if (montoCubierto >= monto) return 'PAGADO';
    if (dateToSqlDateString(new Date(vencimiento)) < hoy) return 'VENCIDO';
    return montoCubierto > 0 ? 'PARCIAL' : 'PENDIENTE';
}

export function nombreServicio(
    cargo: Pick<Cargo, 'servicioTipo' | 'servicioNombrePersonalizado'>
): string {
    if (cargo.servicioTipo === 'OTRO') return cargo.servicioNombrePersonalizado ?? 'Otro';
    return TIPO_SERVICIO_LABELS[cargo.servicioTipo ?? ''] ?? cargo.servicioTipo ?? '—';
}

/**
 * Lo que falta cobrar de un cargo, en su moneda. "montoCubierto" sólo cuenta
 * cobros vigentes y nunca supera el monto (lo que sobra cubre el cargo
 * siguiente), así que nunca es negativo.
 */
export function restanteDeCargo({ monto, montoCubierto }: Pick<Cargo, 'monto' | 'montoCubierto'>): number {
    return Math.max(0, Math.round((monto - montoCubierto) * 100) / 100);
}

/**
 * Total pendiente de cada servicio: es el monto sugerido al registrar un
 * ingreso. Es de TODO el servicio y no de un cargo puntual, porque el pago se
 * aplica primero al cargo más viejo sin importar desde dónde se registre.
 */
export function totalPendientePorServicio(
    cargos: Pick<Cargo, 'servicioId' | 'monto' | 'montoCubierto'>[]
): Map<string, number> {
    const mapa = new Map<string, number>();
    for (const c of cargos) {
        const pendiente = restanteDeCargo(c);
        if (pendiente === 0) continue;
        mapa.set(c.servicioId, Math.round(((mapa.get(c.servicioId) ?? 0) + pendiente) * 100) / 100);
    }
    return mapa;
}

/**
 * Estado de pago de un servicio, calculado sólo a partir de sus cargos:
 * ATRASADO si alguno venció y le falta cobrar algo (aunque sea una parte). No
 * depende de si el servicio está activo: uno desactivado o finalizado puede
 * seguir debiendo.
 */
export function calcularEstadoPagoServicio(
    cargos: { monto: number; montoCubierto: number; vencimiento: Date }[],
    hoy: string = hoyEnArgentina()
): EstadoPagoServicio {
    return cargos.some((c) => calcularEstadoCargo(c.monto, c.montoCubierto, c.vencimiento, hoy) === 'VENCIDO')
        ? 'ATRASADO'
        : 'AL_DIA';
}
