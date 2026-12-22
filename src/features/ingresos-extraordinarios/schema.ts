// src/features/ingresos-extraordinarios/schema.ts
import { z } from 'zod';
import { zImporte } from '@/lib/importe';
import { MONEDAS } from '@/lib/moneda';
import { ORIGENES_FONDOS } from '@/features/gastos/schema';
import { MAX_CUOTAS, MIN_CUOTAS } from '@/features/gastos/cuotas';

export const CATEGORIAS_INGRESO_EXTRAORDINARIO = [
    'VENTA_EQUIPAMIENTO',
    'DEVOLUCION_DINERO',
    'PRESTAMO_OTORGADO',
    'OTROS',
] as const;
export type CategoriaIngresoExtraordinario = (typeof CATEGORIAS_INGRESO_EXTRAORDINARIO)[number];

export const CATEGORIA_INGRESO_LABELS: Record<CategoriaIngresoExtraordinario, string> = {
    VENTA_EQUIPAMIENTO: 'Venta de Equipamiento',
    DEVOLUCION_DINERO: 'Devolución de Dinero',
    PRESTAMO_OTORGADO: 'Préstamo Otorgado',
    OTROS: 'Otros',
};

export const MODALIDADES_INGRESO = ['SIN_VENCIMIENTO', 'PAGO_UNICO', 'CUOTAS'] as const;
export type ModalidadIngreso = (typeof MODALIDADES_INGRESO)[number];

export const MODALIDAD_INGRESO_LABELS: Record<ModalidadIngreso, string> = {
    SIN_VENCIMIENTO: 'Sin Vencimiento',
    PAGO_UNICO: 'Pago Único',
    CUOTAS: 'Pago en Cuotas',
};

export { MIN_CUOTAS, MAX_CUOTAS };

const optionalString = (max: number) =>
    z.preprocess((val) => (val === '' ? undefined : val), z.string().trim().max(max).optional());

const fechaIso = (mensaje: string) => z.iso.date(mensaje);

// Cada modalidad pide lo suyo; lo que no corresponde se ignora (el servidor
// sólo guarda lo de la modalidad elegida).
export const IngresoExtraordinarioSchema = z
    .object({
        persona: z.string({ error: 'Escribí quién nos debe el dinero' }).trim().min(2, 'Escribí quién nos debe el dinero').max(120),
        concepto: z.string({ error: 'Escribí el concepto' }).trim().min(2, 'Escribí el concepto').max(200),
        categoria: z.enum(CATEGORIAS_INGRESO_EXTRAORDINARIO, { error: 'Elegí una categoría' }),
        montoTotal: zImporte({ mensaje: 'El importe total debe ser mayor a 0' }),
        moneda: z.enum(MONEDAS),
        modalidad: z.enum(MODALIDADES_INGRESO, { error: 'Elegí la modalidad de devolución' }),
        // Pago único.
        fechaVencimiento: z.preprocess((v) => (v === '' ? undefined : v), fechaIso('Fecha de vencimiento inválida').optional()),
        // Pago en cuotas.
        cuotas: z.preprocess(
            (val) => (val === '' || val === null || val === undefined ? undefined : Number(val)),
            z.number().optional().catch(undefined)
        ),
        fechaPrimeraCuota: z.preprocess((v) => (v === '' ? undefined : v), fechaIso('Fecha de la primera cuota inválida').optional()),
        notas: optionalString(2000),
    })
    .refine((i) => i.modalidad !== 'PAGO_UNICO' || !!i.fechaVencimiento, {
        message: 'Ingresá la fecha de vencimiento',
        path: ['fechaVencimiento'],
    })
    .refine((i) => i.modalidad !== 'CUOTAS' || (Number.isInteger(i.cuotas) && i.cuotas! >= MIN_CUOTAS && i.cuotas! <= MAX_CUOTAS), {
        message: `Ingresá una cantidad de ${MIN_CUOTAS} a ${MAX_CUOTAS} cuotas`,
        path: ['cuotas'],
    })
    .refine((i) => i.modalidad !== 'CUOTAS' || !!i.fechaPrimeraCuota, {
        message: 'Ingresá la fecha de la primera cuota',
        path: ['fechaPrimeraCuota'],
    });

export type IngresoExtraordinarioInput = z.input<typeof IngresoExtraordinarioSchema>;
export type IngresoExtraordinarioDatos = z.output<typeof IngresoExtraordinarioSchema>;

export const CobroExtraordinarioSchema = z.object({
    ingresoId: z.string().min(1),
    monto: zImporte({ mensaje: 'El importe debe ser mayor a 0' }),
    fecha: z.iso.date('Fecha inválida'),
    cuentaDestino: z.enum(ORIGENES_FONDOS, { error: 'Elegí la cuenta de destino' }),
    // Moneda en la que se recibió el dinero ("monto" va en ésta). Vacío = la del ingreso.
    // Un ingreso en dólares se puede cobrar en pesos: la cotización la pone el servidor.
    monedaPago: z.preprocess((v) => (v === '' ? undefined : v), z.enum(MONEDAS).optional()),
    notas: optionalString(2000),
});

export type CobroExtraordinarioInput = z.input<typeof CobroExtraordinarioSchema>;
