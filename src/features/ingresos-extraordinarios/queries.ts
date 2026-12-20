// src/features/ingresos-extraordinarios/queries.ts
import { cache } from 'react';
import { pool, type Consultable } from '@/lib/db';
import { sqlCotizacionBlueVenta } from '@/lib/cotizacion-dolar';
import { hoyEnArgentina } from '@/features/services/calendario';
import { cubrirCuotas, redondear, resumirIngreso } from './services';
import type { CobroExtraordinario, CuotaExtraordinaria, IngresoExtraordinario } from './types';

// Una sola lectura trae todo (ingresos, calendario y cobros): son pocos y así
// la cascada de cobros sobre las cuotas se calcula en un solo lugar (services.ts).
export async function getIngresosExtraordinarios(db: Consultable = pool): Promise<IngresoExtraordinario[]> {
    const { rows } = await db.query(
        `SELECT ie.id, ie.persona, ie.concepto, ie.categoria, ie.monto_total, ie.moneda, ie.modalidad, ie.notas,
                ie.servicio_origen_id, ie.created_at, ie.anulado_at, ie.anulado_motivo, ie.updated_at::text AS version,
                COALESCE((
                    SELECT json_agg(json_build_object(
                        'id', q.id, 'numero', q.numero, 'fecha', q.fecha::text, 'monto', q.monto,
                        'tipo_cambio', CASE WHEN ie.moneda = 'ARS' THEN 1
                                       ELSE ${sqlCotizacionBlueVenta('LEAST(q.fecha, CURRENT_DATE)')} END,
                        'estimada', q.fecha > CURRENT_DATE
                    ) ORDER BY q.fecha, q.numero)
                    FROM ingresos_extraordinarios_cuotas q WHERE q.ingreso_id = ie.id
                ), '[]'::json) AS cuotas,
                COALESCE((
                    SELECT json_agg(json_build_object(
                        'id', c.id, 'fecha', c.fecha::text, 'monto', c.monto, 'moneda', c.moneda,
                        'tipo_cambio', c.tipo_cambio, 'cuenta_destino', c.cuenta_destino, 'notas', c.notas,
                        'monto_recibido', c.monto_recibido, 'moneda_recibida', c.moneda_recibida,
                        'pago_origen_id', c.pago_origen_id, 'created_at', c.created_at, 'version', c.updated_at::text
                    ) ORDER BY c.fecha, c.created_at, c.id)
                    FROM ingresos_extraordinarios_cobros c WHERE c.ingreso_id = ie.id
                ), '[]'::json) AS cobros
         FROM ingresos_extraordinarios ie
         ORDER BY ie.created_at DESC, ie.id`
    );
    const hoy = hoyEnArgentina();
    return rows.map((r) => mapIngreso(r, hoy));
}

/** Lo mismo para todo lo que se arma en una misma visita (menú, página, avisos). */
export const getIngresosExtraordinariosDelRequest = cache(() => getIngresosExtraordinarios());

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- fila cruda de la consulta de arriba
export function mapIngreso(r: any, hoy: string): IngresoExtraordinario {
    const cobros: CobroExtraordinario[] = (r.cobros as any[]).map((c) => ({ // eslint-disable-line @typescript-eslint/no-explicit-any
        id: c.id,
        ingresoId: r.id,
        fecha: c.fecha,
        monto: Number(c.monto),
        moneda: c.moneda,
        tipoCambio: c.tipo_cambio === null ? null : Number(c.tipo_cambio),
        cuentaDestino: c.cuenta_destino,
        notas: c.notas,
        pagoOrigenId: c.pago_origen_id,
        montoRecibido: c.monto_recibido === null ? null : Number(c.monto_recibido),
        monedaRecibida: c.moneda_recibida,
        createdAt: new Date(c.created_at),
        version: c.version,
    }));
    const cobrado = redondear(cobros.reduce((suma, c) => suma + c.monto, 0));
    const crudas = r.cuotas as any[]; // eslint-disable-line @typescript-eslint/no-explicit-any
    const cubiertos = cubrirCuotas(crudas.map((q) => Number(q.monto)), cobrado);
    const cuotas: CuotaExtraordinaria[] = crudas.map((q, i) => {
        const monto = Number(q.monto);
        return {
            id: q.id,
            numero: q.numero,
            fecha: q.fecha,
            monto,
            cubierto: cubiertos[i],
            restante: redondear(monto - cubiertos[i]),
            tipoCambio: q.tipo_cambio === null ? null : Number(q.tipo_cambio),
            cotizacionEstimada: q.estimada,
        };
    });
    const montoTotal = Number(r.monto_total);
    const resumen = resumirIngreso({ montoTotal, modalidad: r.modalidad, anulado: r.anulado_at !== null }, cuotas, cobrado, hoy);
    return {
        id: r.id,
        persona: r.persona,
        concepto: r.concepto,
        categoria: r.categoria,
        montoTotal,
        moneda: r.moneda,
        modalidad: r.modalidad,
        notas: r.notas,
        servicioOrigenId: r.servicio_origen_id,
        createdAt: r.created_at,
        anuladoAt: r.anulado_at,
        anuladoMotivo: r.anulado_motivo,
        version: r.version,
        cuotas,
        cobros,
        ...resumen,
    };
}

export interface CobroExtraordinarioAnulado {
    registroAnuladoId: string;
    motivo: string;
    anuladoAt: Date;
    cobro: Omit<CobroExtraordinario, 'version' | 'createdAt'>;
    persona: string;
    concepto: string;
}

export async function getCobrosExtraordinariosAnulados(): Promise<CobroExtraordinarioAnulado[]> {
    const { rows } = await pool.query(
        `SELECT ra.id, ra.motivo, ra.anulado_at, ra.datos->>'id' AS cobro_id, ra.datos->>'ingreso_id' AS ingreso_id,
                ra.datos->>'fecha' AS fecha, (ra.datos->>'monto')::numeric AS monto, ra.datos->>'moneda' AS moneda,
                ra.datos->>'cuenta_destino' AS cuenta_destino, ra.datos->>'notas' AS notas,
                ra.datos->>'pago_origen_id' AS pago_origen_id,
                ie.persona, ie.concepto
         FROM registros_anulados ra
         LEFT JOIN ingresos_extraordinarios ie ON ie.id = ra.datos->>'ingreso_id'
         WHERE ra.tabla = 'ingresos_extraordinarios_cobros' AND ra.restaurado_at IS NULL
         ORDER BY ra.anulado_at DESC`
    );
    return rows.map((r) => ({
        registroAnuladoId: r.id,
        motivo: r.motivo,
        anuladoAt: r.anulado_at,
        persona: r.persona ?? '—',
        concepto: r.concepto ?? '—',
        cobro: {
            id: r.cobro_id,
            ingresoId: r.ingreso_id,
            fecha: r.fecha.slice(0, 10),
            monto: Number(r.monto),
            moneda: r.moneda,
            tipoCambio: null,
            cuentaDestino: r.cuenta_destino,
            notas: r.notas,
            pagoOrigenId: r.pago_origen_id,
            montoRecibido: null,
            monedaRecibida: null,
        },
    }));
}
