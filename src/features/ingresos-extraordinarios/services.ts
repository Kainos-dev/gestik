// src/features/ingresos-extraordinarios/services.ts
// Lógica pura de Ingresos Extraordinarios (sin base de datos).
import { fechasDeCuotas, importeCuota } from '@/features/gastos/cuotas';
import { hoyEnArgentina } from '@/features/services/calendario';
import type { CuotaExtraordinaria, EstadoIngresoExtraordinario } from './types';
import type { ModalidadIngreso } from './schema';

export const redondear = (n: number) => Math.round(n * 100) / 100;

export interface CuotaCalculada {
    numero: number;
    fecha: string; // "YYYY-MM-DD"
    monto: number;
}

/**
 * Calendario de un ingreso nuevo.
 *  - Sin vencimiento: no tiene cuotas.
 *  - Pago único: una sola, por el total.
 *  - Cuotas: una por mes desde la primera. Los centavos que sobran de la
 *    división van de a uno a las primeras (100 en 3 → 33,34 + 33,33 + 33,33) y
 *    en un mes sin ese día se usa el último (31/01 → 28/02 → 31/03).
 */
export function calcularCalendario(
    modalidad: ModalidadIngreso,
    montoTotal: number,
    opciones: { fechaVencimiento?: string; cuotas?: number; fechaPrimeraCuota?: string }
): CuotaCalculada[] {
    if (modalidad === 'SIN_VENCIMIENTO') return [];
    if (modalidad === 'PAGO_UNICO') {
        if (!opciones.fechaVencimiento) throw new Error('Falta la fecha de vencimiento');
        return [{ numero: 1, fecha: opciones.fechaVencimiento, monto: redondear(montoTotal) }];
    }
    const { cuotas, fechaPrimeraCuota } = opciones;
    if (!cuotas || !fechaPrimeraCuota) throw new Error('Faltan la cantidad de cuotas y la fecha de la primera');
    const fechas = fechasDeCuotas(new Date(`${fechaPrimeraCuota}T00:00:00Z`), cuotas);
    return fechas.map((fecha, i) => ({ numero: i + 1, fecha, monto: importeCuota(montoTotal, cuotas, i + 1) }));
}

/**
 * Lo cubierto de cada cuota. Los cobros no se asocian a una cuota puntual: se
 * aplican de la más vieja a la más nueva (como los pagos de un servicio), así un
 * cobro parcial completa la cuota siguiente y uno anticipado cubre las que
 * vienen, sin tener que repartirlo a mano.
 */
export function cubrirCuotas(montos: number[], cobrado: number): number[] {
    let disponible = Math.round(cobrado * 100);
    return montos.map((monto) => {
        const centavos = Math.round(monto * 100);
        const cubre = Math.min(centavos, Math.max(0, disponible));
        disponible -= cubre;
        return cubre / 100;
    });
}

export interface ResumenIngreso {
    cobrado: number;
    restante: number;
    estado: EstadoIngresoExtraordinario;
    proximoVencimiento: string | null;
    cuotasCobradas: number;
    cuotasTotales: number;
}

/**
 * Estado de un ingreso. VENCIDO sólo si una cuota con saldo ya pasó su fecha:
 * un ingreso sin vencimiento nunca se atrasa. "hoy" es el día en Argentina.
 */
export function resumirIngreso(
    ingreso: { montoTotal: number; modalidad: ModalidadIngreso; anulado: boolean },
    cuotas: Pick<CuotaExtraordinaria, 'fecha' | 'cubierto' | 'restante'>[],
    cobrado: number,
    hoy: string = hoyEnArgentina()
): ResumenIngreso {
    const restante = Math.max(0, redondear(ingreso.montoTotal - cobrado));
    const conSaldo = cuotas.filter((c) => c.restante > 0);
    const proximoVencimiento = conSaldo.length ? conSaldo[0].fecha : null;
    let estado: EstadoIngresoExtraordinario;
    if (ingreso.anulado) estado = 'ANULADO';
    else if (restante === 0) estado = 'SALDADO';
    else if (proximoVencimiento !== null && proximoVencimiento < hoy) estado = 'VENCIDO';
    else estado = cobrado > 0 ? 'PARCIAL' : 'PENDIENTE';
    return {
        cobrado: redondear(cobrado),
        restante,
        estado,
        proximoVencimiento,
        cuotasCobradas: cuotas.filter((c) => c.restante === 0).length,
        cuotasTotales: cuotas.length,
    };
}

/** ¿Se puede cobrar este importe? No puede superar lo que falta ni ser menor a un centavo. */
export function validarImporteDeCobro(importe: number, restante: number): { ok: true } | { ok: false; error: string } {
    if (!(importe >= 0.01)) return { ok: false, error: 'El importe debe ser mayor a 0' };
    if (Math.round(importe * 100) > Math.round(restante * 100)) {
        return { ok: false, error: 'El importe supera lo que falta cobrar. Usá "Completar Total Pendiente".' };
    }
    return { ok: true };
}

/**
 * Cuántos dólares cubre un cobro recibido en pesos, con la misma cuenta que los
 * servicios (pesos / blue venta, redondeado al centavo; ver calcularEquivalenteUsd).
 * Si el redondeo pasa de lo que falta por un centavo (cobro "completar total"),
 * se toma lo que falta: así el saldo cierra en 0 y no queda un centavo suelto.
 * null = importe o cotización inválidos.
 */
export function equivalenteEnMonedaDelIngreso(montoPesos: number, cotizacion: number, restante: number): number | null {
    if (!Number.isFinite(montoPesos) || montoPesos <= 0) return null;
    if (!Number.isFinite(cotizacion) || cotizacion <= 0) return null;
    const equivalente = redondear(montoPesos / cotizacion);
    if (!(equivalente >= 0.01)) return null;
    return equivalente > restante && equivalente - restante <= 0.01 ? redondear(restante) : equivalente;
}
