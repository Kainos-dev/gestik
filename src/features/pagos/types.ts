// src/features/pagos/types.ts
import { Moneda } from '@/lib/moneda';
import type { OrigenFondos } from '@/features/gastos/types';

export type MetodoPago = 'TRANSFERENCIA' | 'EFECTIVO' | 'MERCADO_PAGO' | 'TARJETA' | 'OTRO';

export interface Pago {
    id: string;
    clienteId: string;
    clienteNombre?: string;
    clienteColor?: string;
    servicioId: string | null;
    servicioNombre?: string;
    fecha: Date;
    monto: number; // lo que se acredita al cargo, en la moneda del servicio (o la elegida, si es un pago suelto)
    moneda: Moneda;
    monedaPago: Moneda; // lo que realmente entró (puede diferir de "moneda" — ver tipoCambio)
    montoPagado: number; // monto en monedaPago
    tipoCambio: number | null; // sólo cuando monedaPago != moneda
    metodoPago: MetodoPago;
    cuentaDestino: OrigenFondos; // a qué cuenta entró
    comprobanteUrl: string | null;
    notas: string | null;
    createdAt: Date;
    updatedAt: Date;
}

export function mapPago(row: {
    id: Pago['id'];
    cliente_id: Pago['clienteId'];
    cliente_nombre?: Pago['clienteNombre'] | null;
    cliente_color?: Pago['clienteColor'] | null;
    servicio_id: Pago['servicioId'];
    servicio_nombre?: Pago['servicioNombre'] | null;
    fecha: Pago['fecha'];
    monto: string;
    moneda: Pago['moneda'];
    moneda_pago: Pago['monedaPago'];
    monto_pagado: string;
    tipo_cambio: string | null;
    metodo_pago: Pago['metodoPago'];
    cuenta_destino: Pago['cuentaDestino'] | null; // null en uno anulado antes de que existiera
    comprobante_url: Pago['comprobanteUrl'];
    notas: Pago['notas'];
    created_at: Pago['createdAt'];
    updated_at: Pago['updatedAt'];
}): Pago {
    return {
        id: row.id,
        clienteId: row.cliente_id,
        clienteNombre: row.cliente_nombre ?? undefined,
        clienteColor: row.cliente_color ?? undefined,
        servicioId: row.servicio_id,
        servicioNombre: row.servicio_nombre ?? undefined,
        fecha: row.fecha,
        monto: Number(row.monto), // numeric viene como string desde pg
        moneda: row.moneda,
        monedaPago: row.moneda_pago,
        montoPagado: Number(row.monto_pagado),
        tipoCambio: row.tipo_cambio !== null ? Number(row.tipo_cambio) : null,
        metodoPago: row.metodo_pago,
        cuentaDestino: row.cuenta_destino ?? 'CUENTA',
        comprobanteUrl: row.comprobante_url,
        notas: row.notas,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}
// Un cobro anulado: la fila original completa (tal cual estaba en pagos,
// con su cotización histórica) más los datos de la anulación. Vive en
// registros_anulados hasta que se restaura — ver anularPago/restaurarPago.
export interface PagoAnulado {
    registroAnuladoId: string;
    motivo: string;
    anuladoAt: Date;
    pago: Pago;
}

export function mapPagoAnulado(row: Parameters<typeof mapPago>[0] & { registro_anulado_id: string; motivo: string; anulado_at: Date }): PagoAnulado {
    return {
        registroAnuladoId: row.registro_anulado_id,
        motivo: row.motivo,
        anuladoAt: row.anulado_at,
        pago: mapPago(row),
    };
}
