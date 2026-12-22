// src/features/ingresos-extraordinarios/conversion.ts
// Convertir un servicio en ingreso extraordinario (lógica pura, sin base de
// datos). Se usa igual para la vista previa y para confirmar, así que lo que se
// ve es lo que se guarda.
//
// Qué se conserva: cada cargo del servicio pasa a ser una cuota con la misma
// fecha e importe; cada pago pasa a ser un cobro con la misma fecha, cuenta,
// moneda recibida y cotización. Lo que todavía no se generó (cuotas futuras
// del servicio) se define de nuevo: un monto restante y su calendario.
import { z } from 'zod';
import { zImporte } from '@/lib/importe';
import { hoyEnArgentina } from '@/features/services/calendario';
import type { Moneda } from '@/lib/moneda';
import { CATEGORIAS_INGRESO_EXTRAORDINARIO, MODALIDADES_INGRESO, MAX_CUOTAS, MIN_CUOTAS, type ModalidadIngreso } from './schema';
import { calcularCalendario, cubrirCuotas, redondear, type CuotaCalculada } from './services';

const fechaIso = (mensaje: string) => z.iso.date(mensaje);
const vacioAUndefined = (v: unknown) => (v === '' || v === null ? undefined : v);

export const ConversionSchema = z.object({
    servicioId: z.string().min(1, 'Elegí el servicio'),
    modalidad: z.enum(MODALIDADES_INGRESO, { error: 'Elegí la modalidad' }),
    categoria: z.enum(CATEGORIAS_INGRESO_EXTRAORDINARIO, { error: 'Elegí una categoría' }),
    persona: z.string({ error: 'Escribí quién nos debe el dinero' }).trim().min(2, 'Escribí quién nos debe el dinero').max(120),
    concepto: z.string({ error: 'Escribí el concepto' }).trim().min(2, 'Escribí el concepto').max(200),
    // Lo que falta cobrar y todavía no tiene cargo. Vacío = nada más: sólo lo ya facturado.
    montoRestante: z.preprocess(vacioAUndefined, zImporte({ mensaje: 'El monto restante debe ser mayor a 0' }).optional()),
    cuotasRestantes: z.preprocess((v) => (v === '' || v == null ? undefined : Number(v)), z.number().optional().catch(undefined)),
    fechaPrimeraCuota: z.preprocess(vacioAUndefined, fechaIso('Fecha de la primera cuota inválida').optional()),
    fechaVencimiento: z.preprocess(vacioAUndefined, fechaIso('Fecha de vencimiento inválida').optional()),
    // Para comprobar el plan: si se completan, la vista previa y la confirmación exigen que coincidan.
    totalAcordado: z.preprocess(vacioAUndefined, zImporte({ mensaje: 'El total acordado debe ser mayor a 0' }).optional()),
    cuotasAcordadas: z.preprocess((v) => (v === '' || v == null ? undefined : Number(v)), z.number().optional().catch(undefined)),
    notas: z.preprocess(vacioAUndefined, z.string().trim().max(2000).optional()),
});
export type ConversionInput = z.input<typeof ConversionSchema>;
export type ConversionDatos = z.output<typeof ConversionSchema>;

export interface ServicioParaConvertir {
    id: string;
    nombre: string;
    moneda: Moneda;
    clienteNombre: string;
    cargos: { id: string; vencimiento: string; monto: number }[]; // vencimiento "YYYY-MM-DD"
    pagos: {
        id: string;
        fecha: string; // "YYYY-MM-DD"
        monto: number; // lo acreditado al servicio, en su moneda
        monedaPago: Moneda;
        montoPagado: number; // lo que realmente llegó
        tipoCambio: number | null;
        cuentaDestino: string;
        notas: string | null;
        createdAt: string;
    }[];
}

export interface CobroConvertido {
    pagoId: string;
    fecha: string;
    monto: number;
    moneda: Moneda;
    montoRecibido: number | null; // sólo si se recibió otra cosa que lo acreditado
    monedaRecibida: Moneda | null;
    tipoCambio: number | null;
    cuentaDestino: string;
    notas: string | null;
    createdAt: string;
}

export interface CuotaConvertida extends CuotaCalculada {
    origen: 'CARGO' | 'NUEVA';
    cargoId: string | null;
    cubierto: number;
}

export type PlanConversion =
    | {
          ok: true;
          total: number;
          cobrado: number;
          restante: number;
          moneda: Moneda;
          cuotas: CuotaConvertida[];
          cobros: CobroConvertido[];
          // De dónde sale el total: lo ya facturado (cargos), lo cobrado, lo pendiente de esos cargos y lo que falta programar.
          desglose: { cargos: number; facturado: number; cobrado: number; pendienteDeCargos: number; aProgramar: number; cuotasExistentes: number; cuotasNuevas: number };
          avisos: string[];
      }
    | { ok: false; error: string };

export function planearConversion(servicio: ServicioParaConvertir, d: ConversionDatos): PlanConversion {
    const facturado = redondear(servicio.cargos.reduce((t, c) => t + c.monto, 0));
    const cobrado = redondear(servicio.pagos.reduce((t, p) => t + p.monto, 0));
    const resto = d.montoRestante ?? 0;
    const total = redondear(facturado + resto);
    if (total <= 0) return { ok: false, error: 'No hay nada para convertir: el servicio no tiene cargos ni monto restante.' };
    if (total + 0.004 < cobrado) {
        return { ok: false, error: `Lo ya cobrado (${cobrado}) supera el total del ingreso (${total}). Aumentá el monto restante.` };
    }

    const cargos = [...servicio.cargos].sort((a, b) => a.vencimiento.localeCompare(b.vencimiento) || a.id.localeCompare(b.id));
    let calendario: Omit<CuotaConvertida, 'cubierto'>[] = [];
    const avisos: string[] = [];

    const modalidad: ModalidadIngreso = d.modalidad;
    if (modalidad === 'CUOTAS') {
        const existentes = cargos.map((c, i) => ({ numero: i + 1, fecha: c.vencimiento, monto: c.monto, origen: 'CARGO' as const, cargoId: c.id }));
        let nuevas: CuotaCalculada[] = [];
        if (resto > 0) {
            const n = d.cuotasRestantes;
            if (!Number.isInteger(n) || n! < 1 || n! > MAX_CUOTAS) return { ok: false, error: `Ingresá cuántas cuotas faltan (de 1 a ${MAX_CUOTAS})` };
            if (!d.fechaPrimeraCuota) return { ok: false, error: 'Ingresá la fecha de la primera cuota que falta' };
            const ultimo = existentes.at(-1)?.fecha;
            if (ultimo && d.fechaPrimeraCuota <= ultimo) {
                return { ok: false, error: `La primera cuota que falta debe ser posterior a la última ya generada (${ultimo})` };
            }
            nuevas = n === 1
                ? [{ numero: 1, fecha: d.fechaPrimeraCuota, monto: resto }]
                : calcularCalendario('CUOTAS', resto, { cuotas: n!, fechaPrimeraCuota: d.fechaPrimeraCuota });
            if (nuevas.some((c) => !(c.monto >= 0.01))) return { ok: false, error: 'El monto restante es demasiado chico para esa cantidad de cuotas' };
        } else if (d.cuotasRestantes) {
            return { ok: false, error: 'Indicaste cuotas que faltan pero no el monto restante' };
        }
        calendario = [
            ...existentes,
            ...nuevas.map((c, i) => ({ ...c, numero: existentes.length + i + 1, origen: 'NUEVA' as const, cargoId: null })),
        ];
        if (calendario.length < MIN_CUOTAS) return { ok: false, error: 'Con una sola cuota usá la modalidad Pago Único' };
    } else if (modalidad === 'PAGO_UNICO') {
        if (!d.fechaVencimiento) return { ok: false, error: 'Ingresá la fecha de vencimiento' };
        calendario = [{ numero: 1, fecha: d.fechaVencimiento, monto: total, origen: 'NUEVA', cargoId: null }];
        if (cargos.length > 0) avisos.push('Los cargos del servicio se reúnen en una sola cuota por el total; lo ya cobrado se conserva.');
    } else if (cargos.length > 0) {
        avisos.push('Sin vencimiento: los cargos del servicio dejan de ser cuotas; el saldo queda pendiente sin fecha.');
    }

    const cubiertos = cubrirCuotas(calendario.map((c) => c.monto), cobrado);
    const cuotas = calendario.map((c, i) => ({ ...c, cubierto: cubiertos[i] }));
    const sumaCuotas = redondear(cuotas.reduce((t, c) => t + c.monto, 0));
    if (cuotas.length > 0 && Math.abs(sumaCuotas - total) > 0.004) {
        return { ok: false, error: `Las cuotas suman ${sumaCuotas} y el total es ${total}: revisá los importes.` };
    }
    if (d.cuotasAcordadas !== undefined && modalidad === 'CUOTAS' && cuotas.length !== d.cuotasAcordadas) {
        return { ok: false, error: `El plan tiene ${cuotas.length} cuotas y esperabas ${d.cuotasAcordadas}: ajustá las cuotas que faltan.` };
    }
    if (d.totalAcordado !== undefined && Math.abs(total - d.totalAcordado) > 0.004) {
        return { ok: false, error: `El plan suma ${total} y el total acordado es ${d.totalAcordado}: ajustá el monto restante.` };
    }

    const cobros: CobroConvertido[] = servicio.pagos.map((p) => {
        const distinto = p.monedaPago !== servicio.moneda || Math.abs(p.montoPagado - p.monto) > 0.004;
        return {
            pagoId: p.id,
            fecha: p.fecha,
            monto: p.monto,
            moneda: servicio.moneda,
            montoRecibido: distinto ? p.montoPagado : null,
            monedaRecibida: distinto ? p.monedaPago : null,
            tipoCambio: p.tipoCambio,
            cuentaDestino: p.cuentaDestino,
            notas: p.notas,
            createdAt: p.createdAt,
        };
    });
    if (cobros.some((c) => c.monedaRecibida !== null)) {
        avisos.push('Hay cobros recibidos en otra moneda que la del servicio: se conserva la moneda recibida y la cuenta, así los saldos no cambian.');
    }
    if (cobros.some((c) => c.fecha > hoyEnArgentina())) {
        avisos.push('Hay cobros con fecha futura: se conservan igual.');
    }
    const pendienteDeCargos = redondear(Math.max(0, facturado - cobrado));
    const desglose = {
        cargos: cargos.length,
        facturado,
        cobrado,
        pendienteDeCargos,
        aProgramar: resto,
        cuotasExistentes: cuotas.filter((c) => c.origen === 'CARGO').length,
        cuotasNuevas: cuotas.filter((c) => c.origen === 'NUEVA').length,
    };
    return { ok: true, total, cobrado, restante: redondear(Math.max(0, total - cobrado)), moneda: servicio.moneda, cuotas, cobros, desglose, avisos };
}
