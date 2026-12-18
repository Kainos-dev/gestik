// src/features/gastos/types.ts
import { Moneda } from '@/lib/moneda';
import { estadoEfectivo, hoyEnArgentina } from '@/features/services/calendario';
import type { PeriodoDesactivado } from '@/features/vigencia/periodos';
import { MODALIDADES_PAGO, ORIGENES_FONDOS } from './schema';

export type OrigenFondos = (typeof ORIGENES_FONDOS)[number];

// AUTOMATICO: el cron registra el gasto en su fecha. Es una presunción: sin
// integración con el banco, nadie confirma que el débito se haya hecho.
// MANUAL: el cron crea un vencimiento, y recién se descuenta al registrar el pago.
export type ModalidadPago = (typeof MODALIDADES_PAGO)[number];

// Vencimiento ya creado de un gasto fijo manual. El estado se calcula: está
// pagado si un gasto vigente lo tiene asociado.
export interface VencimientoGastoFijo {
    vencimiento: string; // "YYYY-MM-DD"
    monto: number;
    moneda: Moneda; // la de cuando se creó, aunque después cambie la del gasto fijo
    numeroCuota: number | null;
    estado: 'PENDIENTE' | 'PAGADO' | 'DESCARTADO';
}

export type CategoriaGasto =
    | 'SOFTWARE'
    | 'HOSTING'
    | 'EQUIPAMIENTO'
    | 'MARKETING'
    | 'IMPUESTOS'
    | 'OFICINA'
    | 'OTRO';

export type FrecuenciaGasto = 'MENSUAL' | 'MENSUAL_30_DIAS' | 'ANUAL';
export type EstadoGastoFijo = 'ACTIVO' | 'PAUSADO' | 'FINALIZADO';

// Estado de pago calculado (no se guarda en la DB), separado del ciclo de
// vida (EstadoGastoFijo) — ver calcularEstadoPagoGastoFijo en services.ts.
export type EstadoPagoGastoFijo = 'AL_DIA' | 'VENCIDO';

export interface GastoFijo {
    id: string;
    nombre: string;
    categoria: CategoriaGasto;
    monto: number;
    moneda: Moneda;
    frecuencia: FrecuenciaGasto;
    origenFondos: OrigenFondos;
    modalidadPago: ModalidadPago;
    vencimientos: VencimientoGastoFijo[]; // los ya creados (ver pagosPendientes en vencimientos.ts)
    yaGenero: boolean; // tiene algún gasto (aunque esté anulado) o vencimiento
    fechaInicio: Date;
    proximoVencimiento: Date | null;
    fechaFin: string | null; // "YYYY-MM-DD", último día (inclusive); null = sin finalización
    periodos: PeriodoDesactivado[]; // cuándo estuvo desactivado, del más viejo al más nuevo
    // Plan de cuotas (null = gasto fijo común). fechaInicio es la primera cuota,
    // fechaFin la última, y monto el de las cuotas sin centavos de más: el
    // importe exacto de cada una sale de montoDelPago (cuotas.ts).
    cuotas: number | null;
    montoTotal: number | null;
    cuotasPagadas: number; // registradas y vigentes
    totalPagado: number; // lo que suman (cambia si se corrige el importe de alguna)
    cuotasAnuladas: number; // registradas y después anuladas: no se generan de nuevo
    estado: EstadoGastoFijo; // lo guardado
    estadoEfectivo: EstadoGastoFijo; // lo que se muestra (ver estadoEfectivo en services/calendario.ts)
    notas: string | null;
    createdAt: Date;
    updatedAt: Date;
}

// Gasto ya registrado (o vencimiento manual sin pagar) después de la
// finalización elegida, o desde la desactivación
export interface GastoPosterior {
    pendiente?: true; // todavía no se pagó
    id: string;
    fecha: string; // "YYYY-MM-DD"
    monto: number;
    moneda: Moneda;
}

export type ResultadoGastoFijo =
    | { ok: true }
    // gastosPosteriores: hay que confirmar, y se conservan igual.
    // cuotasVencidas: cuotas del plan con fecha de hoy o anterior, que el cron
    // va a registrar. También hay que confirmarlas.
    | { ok: false; error: string; gastosPosteriores?: GastoPosterior[]; cuotasVencidas?: string[] };

export function mapGastoFijo(row: {
    id: GastoFijo['id'];
    nombre: GastoFijo['nombre'];
    categoria: GastoFijo['categoria'];
    monto: string;
    moneda: GastoFijo['moneda'];
    frecuencia: GastoFijo['frecuencia'];
    origen_fondos: GastoFijo['origenFondos'];
    modalidad_pago: GastoFijo['modalidadPago'];
    vencimientos: GastoFijo['vencimientos'];
    ya_genero: boolean;
    fecha_inicio: GastoFijo['fechaInicio'];
    proximo_vencimiento: GastoFijo['proximoVencimiento'];
    fecha_fin: GastoFijo['fechaFin'];
    periodos: GastoFijo['periodos'];
    cuotas: GastoFijo['cuotas'];
    monto_total: string | null;
    cuotas_pagadas: number;
    total_pagado: string;
    cuotas_anuladas: number;
    estado: GastoFijo['estado'];
    notas: GastoFijo['notas'];
    created_at: GastoFijo['createdAt'];
    updated_at: GastoFijo['updatedAt'];
}): GastoFijo {
    return {
        id: row.id,
        nombre: row.nombre,
        categoria: row.categoria,
        monto: Number(row.monto),
        moneda: row.moneda,
        frecuencia: row.frecuencia,
        origenFondos: row.origen_fondos,
        modalidadPago: row.modalidad_pago,
        vencimientos: row.vencimientos,
        yaGenero: row.ya_genero,
        fechaInicio: row.fecha_inicio,
        proximoVencimiento: row.proximo_vencimiento,
        fechaFin: row.fecha_fin,
        periodos: row.periodos,
        cuotas: row.cuotas,
        montoTotal: row.monto_total === null ? null : Number(row.monto_total),
        cuotasPagadas: row.cuotas_pagadas,
        totalPagado: Number(row.total_pagado),
        cuotasAnuladas: row.cuotas_anuladas,
        estado: row.estado,
        estadoEfectivo: estadoEfectivo(row.estado, row.fecha_fin, hoyEnArgentina(), row.periodos),
        notas: row.notas,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

export interface Gasto {
    id: string;
    gastoFijoId: string | null;
    gastoFijoNombre?: string; // sólo viene poblado cuando la query hace JOIN
    categoria: CategoriaGasto;
    descripcion: string;
    monto: number;
    moneda: Moneda;
    fecha: Date;
    // null sólo en gastos sueltos cargados antes de que existiera el campo
    // (no se descuentan de ninguna cuenta) — ver migración agregar-origen-fondos-a-gastos.
    origenFondos: OrigenFondos | null;
    // Gasto en dólares de ARQ que se cubrió con pesos: cuánto salió de cada
    // saldo y con qué cotización. Es una estimación, no una conversión confirmada.
    conversionArq: { usdc: number; ars: number; cotizacion: number; cotizacionAt: Date; programado: boolean } | null;
    notas: string | null;
    createdAt: Date;
    updatedAt: Date;
}

export function mapGasto(row: {
    id: Gasto['id'];
    gasto_fijo_id: Gasto['gastoFijoId'];
    gasto_fijo_nombre?: Gasto['gastoFijoNombre'] | null;
    categoria: Gasto['categoria'];
    descripcion: Gasto['descripcion'];
    monto: string;
    moneda: Gasto['moneda'];
    fecha: Gasto['fecha'];
    origen_fondos: Gasto['origenFondos'];
    vencimiento_id: string | null;
    arq_usdc: string | null;
    arq_ars: string | null;
    arq_cotizacion: string | null;
    arq_cotizacion_at: Date | null;
    notas: Gasto['notas'];
    created_at: Gasto['createdAt'];
    updated_at: Gasto['updatedAt'];
}): Gasto {
    return {
        id: row.id,
        gastoFijoId: row.gasto_fijo_id,
        gastoFijoNombre: row.gasto_fijo_nombre ?? undefined,
        categoria: row.categoria,
        descripcion: row.descripcion,
        monto: Number(row.monto),
        moneda: row.moneda,
        fecha: row.fecha,
        origenFondos: row.origen_fondos,
        conversionArq:
            row.arq_ars === null || row.arq_cotizacion_at === null
                ? null
                : {
                      usdc: Number(row.arq_usdc),
                      ars: Number(row.arq_ars),
                      cotizacion: Number(row.arq_cotizacion),
                      cotizacionAt: row.arq_cotizacion_at,
                      programado: row.gasto_fijo_id !== null && row.vencimiento_id === null,
                  },
        notas: row.notas,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

export interface GastoAnulado extends Gasto {
    registroAnuladoId: string;
    motivo: string;
    anuladoAt: Date;
}
