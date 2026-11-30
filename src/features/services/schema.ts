// src/features/servicios/schema.ts
import { z } from "zod";
import { zImporte } from "@/lib/importe";
import { MONEDAS } from "@/lib/moneda";
import { cobroIncluido, primerCobro } from "./calendario";

const optionalString = (max: number) =>
  z.preprocess(
    (val) => (val === '' ? undefined : val),
    z.string().trim().max(max).optional()
  );

export const TIPOS_SERVICIO = [
  "DESARROLLO_WEB",
  "MARKETING",
  "HOSTING",
  "SEO",
  "DISENO",
  "MANTENIMIENTO",
  "OTRO",
] as const;

export const FRECUENCIAS_SERVICIO = ["UNICO", "MENSUAL", "ANUAL"] as const;

export const ServicioSchema = z
  .object({
    clienteId: z.string().min(1, 'Seleccioná un cliente'),
    tipo: z.enum(TIPOS_SERVICIO),
    nombrePersonalizado: optionalString(120),
    precio: zImporte({ mensaje: 'El precio debe ser mayor a 0' }),
    moneda: z.enum(MONEDAS),
    frecuencia: z.enum(FRECUENCIAS_SERVICIO),
    fechaInicio: z.coerce.date(),
    // true = se cobra el último día de cada mes (28/29/30/31) en vez del
    // mismo día que la fecha de inicio — ver calcularProximoVencimiento.
    venceFinDeMes: z.boolean().default(false),
    // Último día de servicio, inclusive: "YYYY-MM-DD" (texto, sin hora ni zona
    // horaria) o null si no tiene finalización programada.
    fechaFin: z.iso.date('Fecha inválida').nullable().default(null),
    // Lo único que se cambia al editar. Desactivar y reactivar llevan fecha y
    // tienen sus propias acciones (ver desactivarServicio y reactivarServicio).
    estado: z.literal('FINALIZADO').optional(),
  })
  .refine((data) => cobroIncluido(primerCobro(data), data.fechaFin), {
    message: 'Con esa fecha el servicio no tendría ningún cobro: elegí una igual o posterior al primero',
    path: ['fechaFin'],
  })
  .refine((data) => data.tipo !== 'OTRO' || Boolean(data.nombrePersonalizado), {
    message: 'Especificá el nombre cuando el tipo es "Otro"',
    path: ['nombrePersonalizado'],
  });

export type ServicioFormInput = z.input<typeof ServicioSchema>;
export type ServicioInput = z.output<typeof ServicioSchema>;
