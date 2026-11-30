// src/features/dashboard/proyeccion.ts
// Proyección de cargos que todavía no existen (lógica pura, sin base de datos).
import {
    CalendarioServicio,
    cobroIncluido,
    proximoCobroSinCargo,
    siguienteCobroVigente,
} from '@/features/services/calendario';

export const MAX_PERIODOS_PROYECTADOS = 24;

/**
 * Cobros de un servicio que todavía no tienen cargo y caen en el mes de "mes"
 * (en UTC). Usa el mismo calendario que la renovación, así que proyecta
 * exactamente lo que después se va a generar: arranca en el primer cobro sin
 * cargo (nunca repite un mes que ya lo tiene), respeta la fecha de
 * finalización y los períodos desactivados, y no depende de ningún pago.
 */
export function cobrosProyectadosEnMes(servicio: CalendarioServicio, mes: Date): Date[] {
    const inicioMes = Date.UTC(mes.getUTCFullYear(), mes.getUTCMonth(), 1);
    const inicioMesSiguiente = Date.UTC(mes.getUTCFullYear(), mes.getUTCMonth() + 1, 1);
    const resultado: Date[] = [];

    let cobro = proximoCobroSinCargo(servicio);
    for (let i = 0; i < MAX_PERIODOS_PROYECTADOS && cobro; i++) {
        if (cobro.getTime() >= inicioMesSiguiente || !cobroIncluido(cobro, servicio.fechaFin)) break;
        if (cobro.getTime() >= inicioMes) resultado.push(cobro);
        cobro = siguienteCobroVigente(cobro, servicio);
    }
    return resultado;
}
