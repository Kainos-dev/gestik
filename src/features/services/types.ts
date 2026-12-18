// src/features/servicios/types.ts
import { Moneda } from "@/lib/moneda";
import type { PeriodoDesactivado } from "@/features/vigencia/periodos";
import { calcularEstadoPagoServicio } from "@/features/cargos/services";
import { estadoEfectivo, hoyEnArgentina, inicioPeriodoActual, proximoCobroSinCargo } from "./calendario";

export type TipoServicio =
  | "DESARROLLO_WEB"
  | "MARKETING"
  | "HOSTING"
  | "SEO"
  | "DISENO"
  | "MANTENIMIENTO"
  | "OTRO";

export type FrecuenciaServicio = "UNICO" | "MENSUAL" | "ANUAL";
export type EstadoServicio = "ACTIVO" | "PAUSADO" | "FINALIZADO";

// Calculado a partir de los cargos (no se guarda en la DB), separado del ciclo
// de vida (EstadoServicio) — ver calcularEstadoPagoServicio en cargos/services.ts.
export type EstadoPagoServicio = "AL_DIA" | "ATRASADO";

export interface CargoPosterior {
  id: string;
  impedimentoRetiro?: string;
  vencimiento: string; // "YYYY-MM-DD"
  monto: number;
  moneda: Moneda;
}

export type ResultadoServicio =
  // cargosConservados: cargos impagos que todavía no vencieron y quedaron
  // al finalizarlo a mano (nunca se borran solos).
  | { ok: true; cargosConservados?: number }
  // cargosPosteriores: cargos ya generados que vencen después de la fecha de
  // finalización elegida, o desde la de desactivación. Hay que confirmar, y se
  // conservan igual.
  | { ok: false; error: string; cargosPosteriores?: CargoPosterior[] };

export interface Servicio {
  id: string;
  clienteId: string;
  clienteNombre?: string; // sólo viene poblado cuando la query hace JOIN (listado global)
  clienteColor?: string;
  tipo: TipoServicio;
  nombrePersonalizado: string | null;
  precio: number;
  moneda: Moneda;
  frecuencia: FrecuenciaServicio;
  fechaInicio: Date;
  proximoVencimiento: Date | null;
  venceFinDeMes: boolean; // se cobra el último día de cada mes (ver calcularProximoVencimiento)
  cobraAlFinalizar: boolean; // cada período se cobra cuando termina (no se puede elegir en la app)
  fechaFin: string | null; // "YYYY-MM-DD": último día de servicio, inclusive (null = sin finalización)
  cobrarDesde: string | null; // "YYYY-MM-DD" (ver calendario.ts)
  periodos: PeriodoDesactivado[]; // cuándo estuvo desactivado, del más viejo al más nuevo
  estado: EstadoServicio; // lo guardado
  estadoEfectivo: EstadoServicio; // lo que se muestra (ver estadoEfectivo en calendario.ts)
  ultimoVencimiento: Date | null; // el más nuevo entre sus cargos
  proximoCobro: Date | null; // próximo cobro sin cargo (ver proximoCobroSinCargo)
  inicioPeriodoActual: string | null; // "YYYY-MM-DD" (ver inicioPeriodoActual en calendario.ts)
  estadoPago: EstadoPagoServicio;
  vencimientosConCargo: string[]; // "YYYY-MM-DD" de los cargos que ya existen
  saldoAFavor: number; // cobrado de más que todos sus cargos: cubre los próximos
  createdAt: Date;
  updatedAt: Date;
}

export function mapServicio(row: {
  id: string;
  cliente_id: string;
  cliente_nombre?: string | null;
  cliente_color?: string | null;
  tipo: TipoServicio;
  nombre_personalizado: string | null;
  precio: string;
  moneda: Moneda;
  frecuencia: FrecuenciaServicio;
  fecha_inicio: Date;
  proximo_vencimiento: Date | null;
  vence_fin_de_mes: boolean;
  cobra_al_finalizar: boolean;
  fecha_fin: string | null; // siempre fecha_fin::text (pg lee un date en hora local)
  cobrar_desde: string | null; // siempre cobrar_desde::text
  periodos: PeriodoDesactivado[];
  ultimo_vencimiento: Date | null;
  // Los cargos del servicio, con cuánto se cobró de cada uno (fechas "YYYY-MM-DD").
  cargos: { periodo: string; vencimiento: string; monto: number; monto_cubierto: number }[];
  saldo_a_favor: string;
  estado: EstadoServicio;
  created_at: Date;
  updated_at: Date;
}): Servicio {
  const hoy = hoyEnArgentina();
  const estadoMostrado = estadoEfectivo(row.estado, row.fecha_fin, hoy, row.periodos);
  const calendario = {
    fechaInicio: row.fecha_inicio,
    frecuencia: row.frecuencia,
    venceFinDeMes: row.vence_fin_de_mes,
    proximoVencimiento: row.proximo_vencimiento,
    ultimoVencimiento: row.ultimo_vencimiento,
    fechaFin: row.fecha_fin,
    cobrarDesde: row.cobrar_desde,
    periodos: row.periodos,
  };

  return {
    id: row.id,
    clienteId: row.cliente_id,
    clienteNombre: row.cliente_nombre ?? undefined,
    clienteColor: row.cliente_color ?? undefined,
    tipo: row.tipo,
    nombrePersonalizado: row.nombre_personalizado,
    precio: Number(row.precio),
    moneda: row.moneda,
    frecuencia: row.frecuencia,
    fechaInicio: row.fecha_inicio,
    proximoVencimiento: row.proximo_vencimiento,
    venceFinDeMes: row.vence_fin_de_mes,
    cobraAlFinalizar: row.cobra_al_finalizar,
    fechaFin: row.fecha_fin,
    cobrarDesde: row.cobrar_desde,
    periodos: row.periodos,
    estado: row.estado,
    estadoEfectivo: estadoMostrado,
    ultimoVencimiento: row.ultimo_vencimiento,
    proximoCobro: proximoCobroSinCargo(calendario),
    // Desactivado o finalizado no tiene ningún período en curso.
    inicioPeriodoActual: estadoMostrado === "ACTIVO" ? inicioPeriodoActual(calendario, row.cargos, hoy) : null,
    estadoPago: calcularEstadoPagoServicio(
      row.cargos.map((c) => ({
        monto: c.monto,
        montoCubierto: c.monto_cubierto,
        vencimiento: new Date(c.vencimiento),
      })),
      hoy,
    ),
    vencimientosConCargo: row.cargos.map((c) => c.vencimiento).sort(),
    saldoAFavor: Number(row.saldo_a_favor),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
