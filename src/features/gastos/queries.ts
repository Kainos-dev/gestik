// src/features/gastos/queries.ts
import { pool, type Consultable } from '@/lib/db';
import { GastoFijo, mapGastoFijo, Gasto, GastoAnulado, mapGasto } from './types';
import { sqlPeriodos } from '@/features/vigencia/db';
import { MONEDAS, Moneda } from '@/lib/moneda';
import { cache } from 'react';

// fecha_fin (date) va como texto y después de *, para pisar la versión Date.
// Una cuota automática anulada no vuelve a generarse: cuenta aparte hasta que se
// restaura. Una manual anulada vuelve a ser un vencimiento pendiente.
const COLUMNAS_GASTO_FIJO = `gf.*, gf.fecha_fin::text AS fecha_fin,
       ${sqlPeriodos('gasto_fijo_id', 'gf.id')} AS periodos,
       (SELECT COUNT(*)::int FROM gastos g
        WHERE g.gasto_fijo_id = gf.id AND g.numero_cuota IS NOT NULL) AS cuotas_pagadas,
       (SELECT COALESCE(SUM(g.monto), 0) FROM gastos g
        WHERE g.gasto_fijo_id = gf.id AND g.numero_cuota IS NOT NULL) AS total_pagado,
       (SELECT COUNT(*)::int FROM registros_anulados ra
        WHERE ra.tabla = 'gastos' AND ra.restaurado_at IS NULL AND ra.datos->>'gasto_fijo_id' = gf.id
          AND ra.datos->>'numero_cuota' IS NOT NULL AND ra.datos->>'vencimiento_id' IS NULL) AS cuotas_anuladas,
       (EXISTS (SELECT 1 FROM gastos g WHERE g.gasto_fijo_id = gf.id)
        OR EXISTS (SELECT 1 FROM vencimientos_gasto_fijo v WHERE v.gasto_fijo_id = gf.id)
        OR EXISTS (SELECT 1 FROM registros_anulados ra
                   WHERE ra.tabla = 'gastos' AND ra.restaurado_at IS NULL
                     AND ra.datos->>'gasto_fijo_id' = gf.id)) AS ya_genero,
       COALESCE((SELECT json_agg(json_build_object(
                     'vencimiento', v.vencimiento::text, 'monto', v.monto, 'moneda', v.moneda, 'numeroCuota', v.numero_cuota,
                     'estado', CASE WHEN g.id IS NOT NULL THEN 'PAGADO'
                                    WHEN v.descartado_at IS NOT NULL THEN 'DESCARTADO'
                                    ELSE 'PENDIENTE' END) ORDER BY v.vencimiento)
                 FROM vencimientos_gasto_fijo v
                 LEFT JOIN gastos g ON g.vencimiento_id = v.id
                 WHERE v.gasto_fijo_id = gf.id), '[]'::json) AS vencimientos`;

export async function getGastosFijos(db: Consultable = pool): Promise<GastoFijo[]> {
    const { rows } = await db.query(
        `SELECT ${COLUMNAS_GASTO_FIJO} FROM gastos_fijos gf ORDER BY gf.proximo_vencimiento ASC NULLS LAST`
    );
    return rows.map(mapGastoFijo);
}

/** Los mismos datos para todo lo que se arma en una misma visita (menú y página). */
export const getGastosFijosDelRequest = cache(() => getGastosFijos());

export async function getGastoFijoById(id: string): Promise<GastoFijo | null> {
    const { rows } = await pool.query(`SELECT ${COLUMNAS_GASTO_FIJO} FROM gastos_fijos gf WHERE gf.id = $1`, [id]);
    return rows[0] ? mapGastoFijo(rows[0]) : null;
}

export async function getGastos(): Promise<Gasto[]> {
    const { rows } = await pool.query(
        `SELECT g.*, gf.nombre AS gasto_fijo_nombre
     FROM gastos g
     LEFT JOIN gastos_fijos gf ON gf.id = g.gasto_fijo_id
     ORDER BY g.fecha DESC`
    );
    return rows.map(mapGasto);
}

export interface GastoMes {
    mes: string; // "2026-03"
    moneda: Moneda;
    total: number;
}

export async function getGastosPorMes(): Promise<GastoMes[]> {
    const { rows } = await pool.query(
        `SELECT to_char(date_trunc('month', fecha), 'YYYY-MM') AS mes, moneda, SUM(monto) AS total
     FROM gastos
     WHERE fecha >= date_trunc('month', CURRENT_DATE) - INTERVAL '5 months'
     GROUP BY 1, 2
     ORDER BY 1`
    );

    // Completamos los meses sin gastos con $0 (para no "esconder" meses sin
    // carga) y cada mes con las dos monedas, aunque una no tenga movimiento.
    const mapa = new Map(rows.map((r) => [`${r.mes}:${r.moneda}`, Number(r.total)]));
    const resultado: GastoMes[] = [];
    const hoy = new Date();

    for (let i = 5; i >= 0; i--) {
        const fecha = new Date(hoy.getFullYear(), hoy.getMonth() - i, 1);
        const key = `${fecha.getFullYear()}-${String(fecha.getMonth() + 1).padStart(2, '0')}`;
        for (const moneda of MONEDAS) {
            resultado.push({ mes: key, moneda, total: mapa.get(`${key}:${moneda}`) ?? 0 });
        }
    }

    return resultado;
}

export interface TotalPorMoneda {
    moneda: Moneda;
    total: number;
}

// Solo gastos fijos (Adobe, hosting, etc.) — usado para el Balance de
// Gestión. Los gastos sueltos (una cámara, una notebook) no se descuentan
// ahí, aunque sí se ven en el listado de /gastos y en "Gastos últimos 6
// meses" (getGastosPorMes), que muestra el panorama completo de gasto.
export async function getTotalGastosMes(): Promise<TotalPorMoneda[]> {
    const { rows } = await pool.query(
        `SELECT moneda, COALESCE(SUM(monto), 0) AS total
     FROM gastos
     WHERE date_trunc('month', fecha) = date_trunc('month', CURRENT_DATE)
       AND gasto_fijo_id IS NOT NULL
     GROUP BY moneda`
    );
    const mapa = new Map(rows.map((r) => [r.moneda, Number(r.total)]));
    return MONEDAS.map((moneda) => ({ moneda, total: mapa.get(moneda) ?? 0 }));
}

export async function getGastosAnulados(): Promise<GastoAnulado[]> {
    const { rows } = await pool.query(
        `SELECT g.*, gf.nombre AS gasto_fijo_nombre, ra.id AS registro_anulado_id,
                ra.motivo, ra.anulado_at
         FROM registros_anulados ra
         CROSS JOIN LATERAL jsonb_populate_record(NULL::gastos, ra.datos) g
         LEFT JOIN gastos_fijos gf ON gf.id = g.gasto_fijo_id
         WHERE ra.tabla = 'gastos' AND ra.restaurado_at IS NULL
         ORDER BY ra.anulado_at DESC`
    );
    return rows.map((row) => ({
        ...mapGasto(row),
        registroAnuladoId: row.registro_anulado_id,
        motivo: row.motivo,
        anuladoAt: row.anulado_at,
    }));
}
