// src/features/cargos/types.ts
import { Moneda } from '@/lib/moneda';
import type { EstadoServicio } from '@/features/services/types';
import type { PeriodoDesactivado } from '@/features/vigencia/periodos';
import { puedeQuitarse } from './services';

export type EstadoCargo = 'PENDIENTE' | 'PARCIAL' | 'PAGADO' | 'VENCIDO';

export interface Cargo {
    id: string;
    clienteId: string;
    clienteNombre?: string; // sólo viene poblado cuando la query hace JOIN
    clienteColor?: string;
    servicioId: string;
    servicioTipo?: string;
    servicioNombrePersonalizado?: string | null;
    periodo: Date;
    vencimiento: Date;
    monto: number;
    moneda: Moneda;
    montoCubierto: number; // calculado en la query (waterfall de pagos), no se guarda
    cobraAlFinalizar: boolean; // el período es el que termina en el vencimiento
    sePuedeQuitar: boolean; // ver puedeQuitarse en services.ts
    notas: string | null;
    createdAt: Date;
    updatedAt: Date;
}

export function mapCargo(row: {
    id: Cargo['id'];
    cliente_id: Cargo['clienteId'];
    cliente_nombre?: Cargo['clienteNombre'] | null;
    cliente_color?: Cargo['clienteColor'] | null;
    servicio_id: Cargo['servicioId'];
    servicio_tipo?: Cargo['servicioTipo'] | null;
    servicio_nombre_personalizado?: Cargo['servicioNombrePersonalizado'] | null;
    periodo: Cargo['periodo'];
    vencimiento: Cargo['vencimiento'];
    monto: string;
    moneda: Cargo['moneda'];
    monto_cubierto: string;
    notas: Cargo['notas'];
    es_ultimo: boolean;
    servicio_estado: EstadoServicio;
    servicio_cobra_al_finalizar: boolean;
    servicio_fecha_fin: string | null;
    servicio_periodos: PeriodoDesactivado[];
    created_at: Cargo['createdAt'];
    updated_at: Cargo['updatedAt'];
}): Cargo {
    return {
        id: row.id,
        clienteId: row.cliente_id,
        clienteNombre: row.cliente_nombre ?? undefined,
        clienteColor: row.cliente_color ?? undefined,
        servicioId: row.servicio_id,
        servicioTipo: row.servicio_tipo ?? undefined,
        servicioNombrePersonalizado: row.servicio_nombre_personalizado ?? undefined,
        periodo: row.periodo,
        vencimiento: row.vencimiento,
        monto: Number(row.monto),
        moneda: row.moneda,
        montoCubierto: Number(row.monto_cubierto),
        cobraAlFinalizar: row.servicio_cobra_al_finalizar,
        sePuedeQuitar: puedeQuitarse({
            vencimiento: row.vencimiento,
            montoCubierto: Number(row.monto_cubierto),
            esUltimo: row.es_ultimo,
            servicioEstado: row.servicio_estado,
            servicioFechaFin: row.servicio_fecha_fin,
            servicioPeriodos: row.servicio_periodos,
        }),
        notas: row.notas,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}
