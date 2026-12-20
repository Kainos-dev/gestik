// src/features/ingresos-extraordinarios/proyeccion.ts
// Cuotas y pagos únicos de ingresos extraordinarios para las tarjetas mensuales
// de Balance Mensual (lógica pura). Cada cuota cuenta completa en el mes de su
// vencimiento, cobrada antes, tarde o en partes: igual que un cargo de servicio.
// Un ingreso sin vencimiento no tiene mes, así que nunca entra.
import type { CargoFacturadoMes } from '@/features/dashboard/queries';
import type { IngresoExtraordinario } from './types';

/** "mes" es cualquier fecha del mes buscado; se compara en UTC, como los cargos. */
export function cuotasExtraordinariasDelMes(ingresos: IngresoExtraordinario[], mes: Date): CargoFacturadoMes[] {
    const prefijo = `${mes.getUTCFullYear()}-${String(mes.getUTCMonth() + 1).padStart(2, '0')}`;
    const filas: CargoFacturadoMes[] = [];
    for (const ingreso of ingresos) {
        if (ingreso.estado === 'ANULADO' || ingreso.modalidad === 'SIN_VENCIMIENTO') continue;
        for (const cuota of ingreso.cuotas) {
            if (!cuota.fecha.startsWith(prefijo)) continue;
            const etiqueta = ingreso.modalidad === 'CUOTAS' ? ` · cuota ${cuota.numero} de ${ingreso.cuotas.length}` : '';
            filas.push({
                id: `extra-${ingreso.id}-${cuota.numero}`,
                clienteNombre: ingreso.persona,
                clienteColor: '',
                servicioTipo: 'EXTRAORDINARIO',
                servicioNombrePersonalizado: `${ingreso.concepto}${etiqueta}`,
                vencimiento: new Date(`${cuota.fecha}T00:00:00Z`),
                moneda: ingreso.moneda,
                monto: cuota.monto,
                montoCubierto: cuota.cubierto,
                contribucionMes: cuota.monto,
                tipoCambio: cuota.tipoCambio,
                cotizacionEstimada: cuota.cotizacionEstimada,
                fechaPago: null,
                contribucionMesArs: cuota.tipoCambio !== null ? cuota.monto * cuota.tipoCambio : null,
                proyectado: false,
                extraordinario: true,
            });
        }
    }
    return filas.sort((a, b) => a.vencimiento.getTime() - b.vencimiento.getTime());
}
