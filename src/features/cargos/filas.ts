import { dateToSqlDateString } from '@/lib/utils';
import type { Moneda } from '@/lib/moneda';
import type { CobroProgramado } from '@/features/avisos/motor';
import { inicioPeriodoDelCargo } from '@/features/services/calendario';
import { nombreServicio, restanteDeCargo } from './services';
import type { Cargo } from './types';
import type { IngresoExtraordinario } from '@/features/ingresos-extraordinarios/types';

// Un ingreso extraordinario que se muestra entre los cargos: de qué ingreso es y qué cuota.
export interface OrigenExtraordinario {
    ingreso: IngresoExtraordinario;
    sinVencimiento: boolean;
    cuota: { numero: number; total: number } | null;
}

// Los que no tienen fecha se ordenan al final de lo pendiente.
export const FECHA_SIN_VENCIMIENTO = '9999-12-31';

// Un renglón es un cargo real o un cobro programado, que todavía no tiene cargo
// (el cron lo crea el día que corresponde cobrarlo). Nunca los dos a la vez.
export interface FilaDeCobro {
    clave: string;
    clienteId: string;
    clienteNombre: string;
    clienteColor: string;
    servicioId: string;
    servicioNombre: string;
    moneda: Moneda;
    inicio: string; // "YYYY-MM-DD"
    cobro: string; // "YYYY-MM-DD", día en que corresponde cobrarlo
    monto: number;
    cubierto: number;
    restante: number;
    cargo: Cargo | null; // null = programado
    // Sólo en los programados con saldo: por qué todavía no se puede cobrar.
    antes: string | null;
    // Ingreso extraordinario (no hay cliente ni servicio): clienteId y servicioId quedan vacíos.
    extraordinario: OrigenExtraordinario | null;
}

/** Los cargos y los cobros programados juntos, como los muestran Ingresos y el Panel Móvil. */
export function filasDeCobros(cargos: Cargo[], programados: CobroProgramado[]): FilaDeCobro[] {
    const reales = cargos.map((cargo): FilaDeCobro => {
        const cobro = dateToSqlDateString(new Date(cargo.vencimiento));
        return {
            clave: cargo.id,
            clienteId: cargo.clienteId,
            clienteNombre: cargo.clienteNombre ?? '—',
            clienteColor: cargo.clienteColor ?? '',
            servicioId: cargo.servicioId,
            servicioNombre: nombreServicio(cargo),
            moneda: cargo.moneda,
            inicio: inicioPeriodoDelCargo(
                { periodo: dateToSqlDateString(new Date(cargo.periodo)), vencimiento: cobro },
                cargo.cobraAlFinalizar
            ),
            cobro,
            monto: cargo.monto,
            cubierto: cargo.montoCubierto,
            restante: restanteDeCargo(cargo),
            cargo,
            antes: null,
            extraordinario: null,
        };
    });

    // Un ingreso cubre primero lo más antiguo del servicio: desde un programado
    // sólo se cobra si no queda nada anterior, igual que en Avisos.
    const conCargoPendiente = new Set(reales.filter((f) => f.restante > 0).map((f) => f.servicioId));
    const yaHayUnoSinCobrar = new Set<string>();
    const futuras = programados.map((p): FilaDeCobro => {
        let antes: string | null = null;
        if (p.saldo > 0) {
            if (conCargoPendiente.has(p.servicioId)) antes = 'Primero cobrá lo pendiente';
            else if (yaHayUnoSinCobrar.has(p.servicioId)) antes = 'Primero cobrá el anterior';
            yaHayUnoSinCobrar.add(p.servicioId);
        }
        return {
            clave: p.clave,
            clienteId: p.clienteId,
            clienteNombre: p.clienteNombre,
            clienteColor: p.clienteColor,
            servicioId: p.servicioId,
            servicioNombre: p.servicioNombre,
            moneda: p.moneda,
            inicio: p.inicioPeriodo,
            cobro: p.vencimiento,
            monto: p.monto,
            cubierto: Math.round((p.monto - p.saldo) * 100) / 100,
            restante: p.saldo,
            cargo: null,
            antes,
            extraordinario: null,
        };
    });
    return [...reales, ...futuras];
}

/**
 * Los ingresos extraordinarios como renglones de Cargos. Mismo criterio que los
 * servicios: las cuotas que ya vencieron (cobradas o no), la próxima que falta
 * cobrar y las futuras que ya se cobraron por adelantado. Un ingreso sin
 * vencimiento es un solo renglón, que nunca figura vencido.
 */
export function filasDeIngresosExtraordinarios(ingresos: IngresoExtraordinario[], hoy: string): FilaDeCobro[] {
    const filas: FilaDeCobro[] = [];
    for (const ingreso of ingresos) {
        if (ingreso.estado === 'ANULADO') continue;
        const base = {
            clienteId: '',
            clienteNombre: ingreso.persona,
            clienteColor: '',
            servicioId: '',
            servicioNombre: ingreso.concepto,
            moneda: ingreso.moneda,
            cargo: null,
        };
        if (ingreso.modalidad === 'SIN_VENCIMIENTO') {
            filas.push({
                ...base,
                clave: `extra:${ingreso.id}`,
                inicio: FECHA_SIN_VENCIMIENTO,
                cobro: FECHA_SIN_VENCIMIENTO,
                monto: ingreso.montoTotal,
                cubierto: ingreso.cobrado,
                restante: ingreso.restante,
                antes: null,
                extraordinario: { ingreso, sinVencimiento: true, cuota: null },
            });
            continue;
        }
        const proxima = ingreso.cuotas.find((c) => c.restante > 0);
        for (const cuota of ingreso.cuotas) {
            if (!(cuota.fecha <= hoy || cuota.restante === 0 || cuota === proxima)) continue;
            filas.push({
                ...base,
                clave: `extra:${ingreso.id}:${cuota.numero}`,
                inicio: cuota.fecha,
                cobro: cuota.fecha,
                monto: cuota.monto,
                cubierto: cuota.cubierto,
                restante: cuota.restante,
                // Los cobros cubren primero lo más viejo: no se cobra una cuota con otra anterior pendiente.
                antes: cuota.restante > 0 && proxima && cuota !== proxima ? 'Primero cobrá la cuota anterior' : null,
                extraordinario: {
                    ingreso,
                    sinVencimiento: false,
                    cuota: ingreso.modalidad === 'CUOTAS' ? { numero: cuota.numero, total: ingreso.cuotas.length } : null,
                },
            });
        }
    }
    return filas;
}

/** Primero lo que falta cobrar, de lo más vencido a lo más lejano; después lo cobrado, lo último arriba. */
export function ordenarCobros(filas: FilaDeCobro[]): FilaDeCobro[] {
    return [...filas].sort((a, b) => {
        const pendiente = Number(b.restante > 0) - Number(a.restante > 0);
        if (pendiente !== 0) return pendiente;
        return a.restante > 0 ? a.cobro.localeCompare(b.cobro) : b.cobro.localeCompare(a.cobro);
    });
}
