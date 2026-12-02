// src/features/services/components/vigencia-servicio.ts
import type { DatosVigencia } from '@/features/vigencia/components/vigencia-dialog';
import { TIPO_SERVICIO_LABELS } from '@/lib/constants';
import { dateToSqlDateString } from '@/lib/utils';
import { desactivarServicio, reactivarServicio } from '../actions';
import { fechasDeCobro, proximoCobroSinCargo } from '../calendario';
import type { ResultadoServicio, Servicio } from '../types';

function adaptar(resultado: ResultadoServicio) {
    if (resultado.ok) return { ok: true as const };
    return {
        ok: false as const,
        error: resultado.error,
        posteriores: resultado.cargosPosteriores?.map(({ vencimiento, ...cargo }) => ({ ...cargo, fecha: vencimiento })),
    };
}

/** Lo que necesitan los botones y el campo Estado de un servicio. */
export function vigenciaDeServicio(servicio: Servicio): DatosVigencia {
    const { estado, estadoEfectivo, fechaFin, periodos } = servicio;
    const pendiente = proximoCobroSinCargo({ ...servicio, fechaFin: null });
    return {
        estado,
        estadoEfectivo,
        fechaFin,
        periodos,
        nombre:
            servicio.tipo === 'OTRO' ? (servicio.nombrePersonalizado ?? 'Otro') : TIPO_SERVICIO_LABELS[servicio.tipo],
        registros: 'cargos',
        dondeGestionarlos: 'Si alguno no corresponde, podés quitarlo en Ingresos → Cargos (si no tiene pagos).',
        primeraSinGenerar: pendiente && dateToSqlDateString(pendiente),
        proximas: (nuevos) =>
            servicio.frecuencia === 'UNICO'
                ? []
                : fechasDeCobro({ ...servicio, periodos: nuevos }).filter((dia) => !fechaFin || dia <= fechaFin),
        desactivar: async (desde, conservar) => adaptar(await desactivarServicio(servicio.id, desde, conservar)),
        desactivarYQuitar: async (desde, motivo, cargos) =>
            adaptar(await desactivarServicio(servicio.id, desde, false, { motivo, cargos })),
        reactivar: async (fecha) => adaptar(await reactivarServicio(servicio.id, fecha)),
    };
}
