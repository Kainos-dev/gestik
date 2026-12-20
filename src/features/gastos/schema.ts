// src/features/gastos/schema.ts
import { z } from 'zod';
import { zImporte } from '@/lib/importe';
import { MONEDAS } from '@/lib/moneda';
import { dateToSqlDateString } from '@/lib/utils';
import { MAX_CUOTAS, MIN_CUOTAS } from './cuotas';

const optionalString = (max: number) =>
    z.preprocess(
        (val) => (val === '' ? undefined : val),
        z.string().trim().max(max).optional()
    );

// Todas las del enum de Postgres: las usa el Historial de Gastos.
export const CATEGORIAS_GASTO = [
    'SOFTWARE',
    'HOSTING',
    'EQUIPAMIENTO',
    'MARKETING',
    'IMPUESTOS',
    'OFICINA',
    'OTRO',
] as const;

// Las únicas que se pueden elegir para un gasto fijo. Las demás siguen en el
// enum para los gastos ya registrados.
export const CATEGORIAS_GASTO_FIJO = ['SOFTWARE', 'EQUIPAMIENTO', 'OFICINA', 'IMPUESTOS', 'OTRO'] as const;

export const FRECUENCIAS_GASTO = ['MENSUAL', 'MENSUAL_30_DIAS', 'ANUAL'] as const;
// De dónde sale la plata de un gasto — refleja el enum "origen_fondos" de
// Postgres (migración agregar-origen-fondos-a-gastos).
// OJO: 'CAJA_AHORRO' es Efectivo (se le cambió la etiqueta, no el valor);
// 'AHORRO' es la Caja de Ahorro, una cuenta aparte.
export const ORIGENES_FONDOS = ['CUENTA', 'ARQ', 'CAJA_AHORRO', 'AHORRO'] as const;
// Cuentas que se llevan sólo en pesos (ARQ lleva además USDC; Mercado Pago admite USD).
export const CUENTAS_SOLO_PESOS: readonly string[] = ['CAJA_AHORRO', 'AHORRO'];
export const esCuentaSoloPesos = (cuenta: string | null | undefined): boolean => !!cuenta && CUENTAS_SOLO_PESOS.includes(cuenta);

// Refleja el enum "modalidad_pago_gasto" de Postgres.
export const MODALIDADES_PAGO = ['AUTOMATICO', 'MANUAL'] as const;

// Gasto fijo: el compromiso recurrente (Adobe, hosting, etc.)
export const GastoFijoSchema = z.object({
    nombre: z.string().trim().min(2, 'El nombre debe tener al menos 2 caracteres').max(120),
    categoria: z.enum(CATEGORIAS_GASTO_FIJO, { error: 'Elegí una categoría' }),
    monto: zImporte({ mensaje: 'El monto debe ser mayor a 0' }),
    moneda: z.enum(MONEDAS),
    frecuencia: z.enum(FRECUENCIAS_GASTO),
    fechaInicio: z.coerce.date(),
    // Último día en que puede generar un pago (inclusive): "YYYY-MM-DD", o null
    // si no tiene finalización programada.
    fechaFin: z.iso.date('Fecha inválida').nullable().default(null),
    // Plan de cuotas: "monto" es el total de la compra, "fechaInicio" la primera
    // cuota, y el servidor calcula la frecuencia (mensual) y la finalización.
    enCuotas: z.boolean().default(false),
    cuotas: z.preprocess(
        (val) => (val === '' || val === null || val === undefined ? undefined : Number(val)),
        z.number().optional().catch(undefined)
    ),
    // Lo único que se cambia al editar. Desactivar y reactivar llevan fecha y
    // tienen sus propias acciones (desactivarGastoFijo y reactivarGastoFijo).
    estado: z.literal('FINALIZADO').optional(),
    origenFondos: z.enum(ORIGENES_FONDOS).optional(),
    // Sin valor, queda la que tenía (o AUTOMATICO si es nuevo).
    modalidadPago: z.enum(MODALIDADES_PAGO).optional(),
    // "notas" no se carga ni se edita: la columna conserva las que existan.
}).refine((g) => !esCuentaSoloPesos(g.origenFondos) || g.moneda === 'ARS', {
    message: 'Efectivo y Caja de Ahorro solo admiten gastos en pesos',
    path: ['origenFondos'],
}).refine((g) => g.enCuotas || !g.fechaFin || g.fechaFin >= dateToSqlDateString(g.fechaInicio), {
    message: 'La fecha de finalización no puede ser anterior a la de inicio',
    path: ['fechaFin'],
}).refine((g) => !g.enCuotas || (Number.isInteger(g.cuotas) && g.cuotas! >= MIN_CUOTAS && g.cuotas! <= MAX_CUOTAS), {
    message: `Ingresá una cantidad de ${MIN_CUOTAS} a ${MAX_CUOTAS} cuotas`,
    path: ['cuotas'],
}).refine((g) => !g.enCuotas || !g.cuotas || Math.round(g.monto * 100) >= g.cuotas, {
    message: 'El total no alcanza para esa cantidad de cuotas',
    path: ['monto'],
});

export type GastoFijoInput = z.input<typeof GastoFijoSchema>;
export type GastoFijoDatos = z.output<typeof GastoFijoSchema>;

// Pago de un vencimiento manual. El vencimiento se identifica por su fecha
// porque puede no estar creado todavía (pago adelantado, o antes del cron).
export const PagoManualSchema = z.object({
    gastoFijoId: z.string().min(1),
    vencimiento: z.iso.date('Vencimiento inválido'),
    fecha: z.coerce.date({ error: 'Elegí la fecha del pago' }),
    monto: zImporte({ mensaje: 'El monto debe ser mayor a 0' }),
    origenFondos: z.enum(ORIGENES_FONDOS, { error: 'Elegí una cuenta de pago' }),
});

export type PagoManualInput = z.input<typeof PagoManualSchema>;

// Gasto: cada salida de plata real (puntual, o la cuota de un gasto fijo)
export const GastoSchema = z.object({
    gastoFijoId: optionalString(50),
    categoria: z.enum(CATEGORIAS_GASTO),
    descripcion: z.string().trim().min(2, 'La descripción debe tener al menos 2 caracteres').max(200),
    monto: zImporte({ mensaje: 'El monto debe ser mayor a 0' }),
    // Se usa solo cuando NO hay gastoFijoId: si lo hay, el server action usa
    // la moneda del gasto fijo (igual que pagos hereda la del servicio).
    moneda: z.enum(MONEDAS),
    fecha: z.coerce.date(),
    // Obligatorio: sin elegirlo no se puede cargar el gasto. La caja de
    // ahorro es sólo en pesos (ver ahorro_mes_ars), así que un gasto en USD
    // tiene que salir de la cuenta — el server action lo vuelve a validar
    // con la moneda ya resuelta (puede venir heredada de un gasto fijo).
    origenFondos: z.enum(ORIGENES_FONDOS, { error: 'Elegí una cuenta de pago' }),
    notas: optionalString(2000),
}).refine((g) => !(esCuentaSoloPesos(g.origenFondos) && g.moneda !== 'ARS'), {
    message: 'Efectivo y Caja de Ahorro se llevan en pesos: para un gasto en USD elegí Mercado Pago o ARQ',
    path: ['origenFondos'],
});

export type GastoInput = z.input<typeof GastoSchema>;
