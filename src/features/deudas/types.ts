// src/features/deudas/types.ts
import { Moneda } from '@/lib/moneda';
import type { ORIGENES_FONDOS } from '@/features/gastos/schema';

export interface Integrante {
    id: string;
    nombre: string;
    activo: boolean;
    // Cuántas deudas tiene asociadas (incluidas las eliminadas): decide si se
    // puede borrar la persona. Sólo viene poblado desde getIntegrantes().
    cantidadDeudas?: number;
    createdAt: Date;
    updatedAt: Date;
}

export function mapIntegrante(row: {
    id: Integrante['id'];
    nombre: Integrante['nombre'];
    activo: Integrante['activo'];
    cantidad_deudas?: string;
    created_at: Integrante['createdAt'];
    updated_at: Integrante['updatedAt'];
}): Integrante {
    return {
        id: row.id,
        nombre: row.nombre,
        activo: row.activo,
        cantidadDeudas: row.cantidad_deudas !== undefined ? Number(row.cantidad_deudas) : undefined,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

// Estado calculado (no se guarda en la DB) a partir de montoTotal vs.
// montoRepuesto — ver calcularEstadoDeuda en services.ts.
export type EstadoDeuda = 'ACTIVA' | 'SALDADA';

export interface Deuda {
    id: string;
    integranteId: string;
    integranteNombre?: string; // sólo viene poblado cuando la query hace JOIN
    descripcion: string;
    montoTotal: number;
    moneda: Moneda;
    montoRepuesto: number; // calculado en la query (SUM de reposiciones), no se guarda
    fecha: Date;
    notas: string | null;
    // Eliminación lógica: si tiene fecha, la deuda no se muestra (salvo en la
    // vista "Eliminadas") pero sus reposiciones se conservan.
    eliminadaAt: Date | null;
    deudaReemplazoId: string | null;
    createdAt: Date;
    updatedAt: Date;
}

export function mapDeuda(row: {
    id: Deuda['id'];
    integrante_id: Deuda['integranteId'];
    integrante_nombre?: Deuda['integranteNombre'] | null;
    descripcion: Deuda['descripcion'];
    monto_total: string;
    moneda: Deuda['moneda'];
    monto_repuesto?: string;
    fecha: Deuda['fecha'];
    notas: Deuda['notas'];
    eliminada_at?: Deuda['eliminadaAt'];
    deuda_reemplazo_id?: Deuda['deudaReemplazoId'];
    created_at: Deuda['createdAt'];
    updated_at: Deuda['updatedAt'];
}): Deuda {
    return {
        id: row.id,
        integranteId: row.integrante_id,
        integranteNombre: row.integrante_nombre ?? undefined,
        descripcion: row.descripcion,
        montoTotal: Number(row.monto_total),
        moneda: row.moneda,
        montoRepuesto: Number(row.monto_repuesto ?? 0),
        fecha: row.fecha,
        notas: row.notas,
        eliminadaAt: row.eliminada_at ?? null,
        deudaReemplazoId: row.deuda_reemplazo_id ?? null,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

export interface ReposicionDeuda {
    origenFondos: (typeof ORIGENES_FONDOS)[number];
    anulacionReversible: boolean;
    anuladaAt: Date | null;
    motivoAnulacion: string | null;
    id: string;
    deudaId: string;
    monto: number; // aplicado a la deuda, en la moneda de la deuda
    monedaPago: Moneda; // moneda que realmente salió del bolsillo
    montoPagado: number; // monto en monedaPago
    tipoCambio: number | null; // sólo cuando monedaPago != moneda de la deuda
    fecha: Date;
    notas: string | null;
    createdAt: Date;
}

export function mapReposicionDeuda(row: {
    origen_fondos?: ReposicionDeuda['origenFondos'];
    anulacion_reversible?: ReposicionDeuda['anulacionReversible'];
    anulada_at?: ReposicionDeuda['anuladaAt'];
    motivo_anulacion?: ReposicionDeuda['motivoAnulacion'];
    id: ReposicionDeuda['id'];
    deuda_id: ReposicionDeuda['deudaId'];
    monto: string;
    moneda_pago: ReposicionDeuda['monedaPago'];
    monto_pagado: string;
    tipo_cambio: string | null;
    fecha: ReposicionDeuda['fecha'];
    notas: ReposicionDeuda['notas'];
    created_at: ReposicionDeuda['createdAt'];
}): ReposicionDeuda {
    return {
        origenFondos: row.origen_fondos ?? 'CUENTA',
        anulacionReversible: row.anulacion_reversible ?? false,
        anuladaAt: row.anulada_at ?? null,
        motivoAnulacion: row.motivo_anulacion ?? null,
        id: row.id,
        deudaId: row.deuda_id,
        monto: Number(row.monto),
        monedaPago: row.moneda_pago,
        montoPagado: Number(row.monto_pagado),
        tipoCambio: row.tipo_cambio !== null ? Number(row.tipo_cambio) : null,
        fecha: row.fecha,
        notas: row.notas,
        createdAt: row.created_at,
    };
}
