// src/features/cargos/services.ts
import type { EstadoCargo } from './types';
import type { EstadoServicio } from '@/features/services/types';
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
 */
export function calcularEstadoCargo(monto: number, montoCubierto: number, vencimiento: Date): EstadoCargo {
    if (montoCubierto >= monto) return 'PAGADO';

    // "vencimiento" se guarda como medianoche UTC del día elegido (igual
    // criterio que formatDate usa para mostrarlo), así que hay que leerlo con
    // los getters UTC acá también — truncar con setHours() local lo corre un
    // día para atrás en timezones negativos (ej. Argentina).
    const fechaVencimiento = new Date(vencimiento);
    const vencimientoUTC = Date.UTC(
        fechaVencimiento.getUTCFullYear(),
        fechaVencimiento.getUTCMonth(),
        fechaVencimiento.getUTCDate(),
    );

    const hoy = new Date();
    const hoyLocal = Date.UTC(hoy.getFullYear(), hoy.getMonth(), hoy.getDate());

    if (vencimientoUTC < hoyLocal) return 'VENCIDO';
    return montoCubierto > 0 ? 'PARCIAL' : 'PENDIENTE';
}
