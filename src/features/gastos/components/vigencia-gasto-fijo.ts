// src/features/gastos/components/vigencia-gasto-fijo.ts
import type { DatosVigencia } from '@/features/vigencia/components/vigencia-dialog';
import { dateToSqlDateString } from '@/lib/utils';
import { desactivarGastoFijo, reactivarGastoFijo } from '../actions';
import { fechasDePago, proximoPago } from '../calendario';
import { PLAN_NO_SE_DESACTIVA } from '../cuotas';
import type { GastoFijo, ResultadoGastoFijo } from '../types';

function adaptar(resultado: ResultadoGastoFijo) {
    if (resultado.ok) return { ok: true as const };
    return { ok: false as const, error: resultado.error, posteriores: resultado.gastosPosteriores };
}

/** Lo que necesitan los botones y el campo Estado de un gasto fijo. */
export function vigenciaDeGastoFijo(gastoFijo: GastoFijo): DatosVigencia {
    const { estado, estadoEfectivo, fechaFin, periodos } = gastoFijo;
    const pendiente = proximoPago({ ...gastoFijo, fechaFin: null });
    return {
        estado,
        estadoEfectivo,
        fechaFin,
        periodos,
        bloqueo: gastoFijo.cuotas === null ? undefined : PLAN_NO_SE_DESACTIVA,
        nombre: gastoFijo.nombre,
        registros: 'gastos',
        dondeGestionarlos: 'Si alguno no corresponde, anulalo en Historial de Gastos.',
        primeraSinGenerar: pendiente && dateToSqlDateString(pendiente),
        proximas: (nuevos) =>
            fechasDePago(gastoFijo, gastoFijo.proximoVencimiento, 120, nuevos).filter(
                (dia) => !fechaFin || dia <= fechaFin
            ),
        desactivar: async (desde, conservar) => adaptar(await desactivarGastoFijo(gastoFijo.id, desde, conservar)),
        reactivar: async (fecha) => adaptar(await reactivarGastoFijo(gastoFijo.id, fecha)),
    };
}
