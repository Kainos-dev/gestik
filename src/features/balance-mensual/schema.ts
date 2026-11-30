// src/features/balance-mensual/schema.ts
import { z } from 'zod';
import { zImporte } from '@/lib/importe';
import { ORIGENES_FONDOS } from '@/features/gastos/schema';

// Carga manual del tipo de cambio (ARS por USD) para poder generar el
// reparto de un mes que tuvo Facturado en USD — ver domain model, PD1.
export const TipoCambioMensualSchema = z.object({
    mes: z.coerce.date(),
    tipoCambio: zImporte({ decimales: 4, mensaje: 'Ingresá un tipo de cambio válido' }),
});

export type TipoCambioMensualInput = z.input<typeof TipoCambioMensualSchema>;

export const TIPOS_MOVIMIENTO_MANUAL = ['INGRESO', 'RETIRO', 'TRANSFERENCIA'] as const;
export const CUENTAS_MANUALES = ORIGENES_FONDOS;

export const MovimientoCuentaSchema = z.object({
    tipo: z.enum(TIPOS_MOVIMIENTO_MANUAL),
    cuenta: z.enum(CUENTAS_MANUALES),
    destino: z.enum(CUENTAS_MANUALES).optional(),
    moneda: z.enum(['ARS', 'USDC']).default('ARS'),
    operacionId: z.uuid().optional(),
    monto: z.union([z.string(), z.number()], { error: 'Ingresá un monto mayor a 0' }),
    fecha: z.coerce.date(),
    descripcion: z.string().trim().max(200).optional(),
}).superRefine((mov, ctx) => {
    const importe = zImporte({ decimales: mov.moneda === 'USDC' ? 6 : 2, mensaje: 'Ingresá un monto mayor a 0' });
    if (!importe.safeParse(mov.monto).success) {
        ctx.addIssue({ code: 'custom', path: ['monto'], message: 'Ingresá un monto mayor a 0' });
    }
    if (mov.moneda === 'USDC' && (mov.cuenta !== 'ARQ' || mov.tipo === 'TRANSFERENCIA')) {
        ctx.addIssue({ code: 'custom', path: ['moneda'], message: 'USDC solo está disponible para ingresos y retiros de ARQ' });
    }
    if (mov.tipo === 'TRANSFERENCIA' && (!mov.destino || mov.destino === mov.cuenta)) {
        ctx.addIssue({ code: 'custom', path: ['destino'], message: 'Elegí otra cuenta como destino' });
    }
});

export type MovimientoCuentaInput = z.input<typeof MovimientoCuentaSchema>;

// Cambio del porcentaje de sueldos: rige desde el mes de "vigenteDesde"
// (ver validarCambioPorcentaje en services.ts).
export const PorcentajeSueldoSchema = z.object({
    porcentaje: zImporte({ mensaje: 'Ingresá un porcentaje mayor a 0' }),
    vigenteDesde: z.coerce.date({ error: 'Elegí desde cuándo se aplica' }),
});

export type PorcentajeSueldoInput = z.input<typeof PorcentajeSueldoSchema>;
