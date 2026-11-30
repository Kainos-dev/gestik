// src/features/gastos/types.ts
import { Moneda } from '@/lib/moneda';
import { ORIGENES_FONDOS } from './schema';

export type OrigenFondos = (typeof ORIGENES_FONDOS)[number];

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
    fechaInicio: Date;
    proximoVencimiento: Date | null;
    fechaFin: string | null; // "YYYY-MM-DD", último día (inclusive); null = sin finalización
    estado: EstadoGastoFijo;
    notas: string | null;
    createdAt: Date;
    updatedAt: Date;
}

// Gasto ya registrado con fecha posterior a la finalización elegida
export interface GastoPosterior {
    id: string;
    fecha: string; // "YYYY-MM-DD"
    monto: number;
    moneda: Moneda;
}

export type ResultadoGastoFijo =
    | { ok: true }
    // gastosPosteriores: hay que confirmar, y se conservan igual.
    | { ok: false; error: string; gastosPosteriores?: GastoPosterior[] };

export function mapGastoFijo(row: {
    id: GastoFijo['id'];
    nombre: GastoFijo['nombre'];
    categoria: GastoFijo['categoria'];
    monto: string;
    moneda: GastoFijo['moneda'];
    frecuencia: GastoFijo['frecuencia'];
    origen_fondos: GastoFijo['origenFondos'];
    fecha_inicio: GastoFijo['fechaInicio'];
    proximo_vencimiento: GastoFijo['proximoVencimiento'];
    fecha_fin: GastoFijo['fechaFin'];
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
        fechaInicio: row.fecha_inicio,
        proximoVencimiento: row.proximo_vencimiento,
        fechaFin: row.fecha_fin,
        estado: row.estado,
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
