// src/features/balance-mensual/queries.ts
import { pool, type Consultable } from '@/lib/db';
import { getCargosFacturadoMes } from '@/features/dashboard/queries';
import { sqlCotizacionBlueVenta } from '@/lib/cotizacion-dolar';
import { PorcentajeSueldo } from './services';
import {
    RepartoMensual,
    mapRepartoMensual,
    MesPendienteDeReparto,
    MovimientoSaldo,
    mapMovimientoSaldo,
} from './types';

// Facturado de un mes (ver getCargosFacturadoMes en dashboard/queries.ts):
// es la base sobre la que se calcula el reparto de ese mes (ver
// calcularReparto en services.ts). La parte en USD se pasa a pesos cargo
// por cargo con el blue venta del día en que se pagó, o el de hoy si
// todavía no se pagó (ver tipoCambio en CargoFacturadoMes). "usdSinCotizacion"
// es lo que no se pudo convertir porque no hay ninguna cotización guardada
// (la API nunca respondió) — mientras sea > 0 el reparto de ese mes no se
// puede generar solo (ver renovarRepartosMensuales).
export interface FacturadoDelMes {
    ars: number;
    usd: number;
    usdEnArs: number;
    usdSinCotizacion: number;
}

export async function getFacturadoDelMes(mes: Date): Promise<FacturadoDelMes> {
    const cargos = await getCargosFacturadoMes(mes);
    const facturado: FacturadoDelMes = { ars: 0, usd: 0, usdEnArs: 0, usdSinCotizacion: 0 };
    for (const c of cargos) {
        if (c.moneda === 'ARS') {
            facturado.ars += c.contribucionMes;
            continue;
        }
        facturado.usd += c.contribucionMes;
        if (c.contribucionMesArs !== null) facturado.usdEnArs += c.contribucionMesArs;
        else facturado.usdSinCotizacion += c.contribucionMes;
    }
    return facturado;
}

// Meses ya cerrados (anteriores al actual) que tuvieron cargos con
// vencimiento ese mes, pero todavía no tienen un reparto generado — ver
// renovar-repartos-mensuales (actions.ts), que recorre esta lista: se
// generan solos, salvo un mes con USD que no se pudo convertir por falta de
// cotización — ése queda pendiente de que alguien cargue el tipo de cambio a
// mano (ver TipoCambioMensualGate). Tope de 24
// meses de catch-up, mismo criterio que MAX_CICLOS_CATCH_UP en
// services/actions.ts y gastos/actions.ts.
const MAX_MESES_CATCH_UP = 24;

export async function getMesesPendientesDeReparto(): Promise<MesPendienteDeReparto[]> {
    const { rows } = await pool.query(
        // El mes de cada vencimiento se toma en UTC (AT TIME ZONE 'UTC'), no en la
        // zona horaria de la sesión: un vencimiento del día 1 a las 00:00 UTC es de
        // ese mes aunque la base esté configurada en hora argentina (UTC-3).
        `WITH meses AS (
       SELECT DISTINCT date_trunc('month', vencimiento AT TIME ZONE 'UTC')::date AS mes FROM cargos WHERE retirado_at IS NULL
     )
     SELECT mes::timestamp AT TIME ZONE 'UTC' AS mes
     FROM meses
     WHERE mes < date_trunc('month', now() AT TIME ZONE 'UTC')::date
       AND mes NOT IN (SELECT mes FROM repartos_mensuales)
     ORDER BY 1 ASC
     LIMIT $1`,
        [MAX_MESES_CATCH_UP]
    );

    const pendientes: MesPendienteDeReparto[] = [];
    for (const row of rows) {
        const { ars, usd, usdSinCotizacion } = await getFacturadoDelMes(row.mes);
        pendientes.push({ mes: row.mes, facturadoArs: ars, facturadoUsd: usd, usdSinCotizacion });
    }
    return pendientes;
}

// Historial de porcentajes de sueldo (el más viejo primero). vigente_desde es
// un date: se arma el Date a medianoche UTC desde el texto, sin pasar por la
// zona horaria local del proceso.
export async function getPorcentajesSueldo(): Promise<PorcentajeSueldo[]> {
    const { rows } = await pool.query(
        `SELECT porcentaje, vigente_desde::text AS desde FROM porcentajes_sueldo ORDER BY vigente_desde ASC`
    );
    return rows.map((r) => ({ porcentaje: Number(r.porcentaje), vigenteDesde: new Date(`${r.desde}T00:00:00Z`) }));
}

export async function getRepartosMensuales(): Promise<RepartoMensual[]> {
    const { rows } = await pool.query(`SELECT * FROM repartos_mensuales ORDER BY mes ASC`);
    return rows.map(mapRepartoMensual);
}

// Movimientos de "Plata disponible en cuenta" y de "Caja de ahorro".
//
// Mercado Pago y Efectivo (CAJA_AHORRO en la base) parten de su último saldo
// inicial. Las reposiciones y los gastos se imputan a su cuenta de origen y los
// ingresos de clientes, a su cuenta de destino. ARQ lleva ARS y USDC por separado.
// Los repartos mensuales no generan movimientos de cuenta.
//
// El total de cada tarjeta y su historial salen de la MISMA lista de
// movimientos (las funciones de abajo), así no pueden desincronizarse.
//
// En ARQ, un gasto en dólares que se cubrió convirtiendo pesos (arq_ars) baja
// esos pesos y, sólo por la otra parte, USDC. Las partes nunca se superponen:
// lo asegura la restricción gastos_conversion_arq.
// Lo mismo vale para un retiro de USDC y una reposición en dólares.
const partesDeArq = (t: string, monto: string, moneda: string) => `
       CROSS JOIN LATERAL (
         SELECT 'ARS' AS moneda, ${t}.arq_ars AS monto WHERE ${t}.arq_ars IS NOT NULL
         UNION ALL
         SELECT 'USDC', ${t}.arq_usdc WHERE ${t}.arq_usdc > 0
         UNION ALL
         SELECT ${moneda}, ${monto} WHERE ${t}.arq_ars IS NULL
       ) parte`;

export type CuentaDeSaldo = 'CUENTA' | 'CAJA_AHORRO' | 'ARQ' | 'AHORRO';

export function sqlMovimientos(cuenta: CuentaDeSaldo): string {
    const esArq = cuenta === 'ARQ';
    // Cada ingreso entra sólo en su cuenta de destino. ARQ lleva lo recibido en
    // pesos y en dólares por separado, sin convertir.
    const pagosDeClientes = `
       UNION ALL
       -- Lo que realmente llegó (monto_pagado/moneda_pago), no lo acreditado
       -- al servicio: si un servicio en USD se pagó en pesos, entran pesos.
       SELECT pa.id, 'PAGO', pa.fecha::date,
              COALESCE('Ingreso de ' || c.nombre, 'Ingreso'),
              ${esArq ? "CASE WHEN COALESCE(pa.moneda_pago, pa.moneda) = 'USD' THEN 'USDC' ELSE 'ARS' END" : 'COALESCE(pa.moneda_pago, pa.moneda)::text'},
              COALESCE(pa.monto_pagado, pa.monto),
              ${esArq ? '1' : `CASE WHEN COALESCE(pa.moneda_pago, pa.moneda) = 'ARS' THEN 1 ELSE ${sqlCotizacionBlueVenta('pa.fecha')} END`},
              1, pa.created_at
       FROM pagos pa
       JOIN inicio i ON pa.fecha::date >= i.desde
       LEFT JOIN clientes c ON c.id = pa.cliente_id
       WHERE pa.cuenta_destino = '${cuenta}'
       UNION ALL
       -- Ingresos extraordinarios: sólo cuenta el dinero que realmente se
       -- cobró y entró a esta cuenta; crear la deuda nunca acredita nada.
       SELECT ic.id, 'INGRESO_EXTRAORDINARIO', ic.fecha,
              'Ingreso extraordinario de ' || ie.persona || ' · ' || ie.concepto,
              ${esArq ? "CASE WHEN COALESCE(ic.moneda_recibida, ic.moneda) = 'USD' THEN 'USDC' ELSE 'ARS' END" : 'COALESCE(ic.moneda_recibida, ic.moneda)::text'},
              COALESCE(ic.monto_recibido, ic.monto),
              ${esArq ? '1' : `CASE WHEN COALESCE(ic.moneda_recibida, ic.moneda) = 'ARS' THEN 1 ELSE ${sqlCotizacionBlueVenta('ic.fecha')} END`},
              1, ic.created_at
       FROM ingresos_extraordinarios_cobros ic
       JOIN ingresos_extraordinarios ie ON ie.id = ic.ingreso_id
       JOIN inicio i ON ic.fecha >= i.desde
       WHERE ic.cuenta_destino = '${cuenta}'
`;

    return `
     saldo_inicial AS (
       SELECT * FROM movimientos_cuenta
       WHERE tipo = 'SALDO_INICIAL' AND cuenta = '${cuenta}'
       ORDER BY fecha DESC, created_at DESC
       LIMIT 1
     ),
     inicio AS (
       SELECT ${esArq ? "'-infinity'::date" : '(SELECT fecha FROM saldo_inicial)'} AS desde
     ),
     movimientos_originales AS (
       SELECT si.id, 'SALDO_INICIAL' AS tipo, si.fecha AS fecha,
              COALESCE(si.descripcion, 'Saldo inicial') AS nombre,
              'ARS' AS moneda_original, si.monto AS monto_original, 1::numeric AS tipo_cambio,
              0 AS orden, si.created_at
       FROM saldo_inicial si
       UNION ALL
       SELECT mc.id, mc.tipo::text, mc.fecha,
              COALESCE(mc.descripcion, CASE WHEN mc.tipo = 'INGRESO' THEN 'Ingreso manual' ELSE 'Retiro manual' END),
              ${esArq ? 'parte.moneda' : 'mc.moneda'},
              CASE WHEN mc.tipo = 'INGRESO' THEN 1 ELSE -1 END * ${esArq ? 'parte.monto' : 'mc.monto'},
              1, CASE WHEN mc.tipo = 'INGRESO' THEN 1 ELSE 2 END, mc.created_at
       FROM movimientos_cuenta mc
       JOIN inicio i ON mc.fecha >= i.desde${esArq ? partesDeArq('mc', 'mc.monto', 'mc.moneda') : ''}
       WHERE mc.tipo IN ('INGRESO', 'RETIRO') AND mc.cuenta = '${cuenta}'
       UNION ALL
       SELECT a.id::text, 'AJUSTE_SALDO', a.fecha, a.motivo, a.moneda, a.diferencia,
              1, 3, a.created_at
       FROM ajustes_saldo a
       JOIN inicio i ON a.fecha >= i.desde
       WHERE a.cuenta = '${cuenta}'
       UNION ALL
       SELECT g.id,
              CASE WHEN g.gasto_fijo_id IS NOT NULL THEN 'GASTO_FIJO' ELSE 'GASTO' END,
              g.fecha::date, COALESCE(gf.nombre, g.descripcion),
              ${esArq ? 'parte.moneda, -parte.monto' : 'g.moneda::text, -g.monto'},
              ${esArq ? '1' : `CASE WHEN g.moneda = 'ARS' THEN 1 ELSE ${sqlCotizacionBlueVenta('g.fecha')} END`},
              2, g.created_at
       FROM gastos g
       JOIN inicio i ON g.fecha::date >= i.desde
       LEFT JOIN gastos_fijos gf ON gf.id = g.gasto_fijo_id${esArq ? partesDeArq('g', 'g.monto', "CASE WHEN g.moneda = 'USD' THEN 'USDC' ELSE 'ARS' END") : ''}
       WHERE g.origen_fondos = '${cuenta}'${pagosDeClientes}
       UNION ALL
       SELECT rd.id, 'REPOSICION_DEUDA', rd.fecha::date, d.descripcion || ' (' || it.nombre || ')',
              ${esArq ? 'parte.moneda, -parte.monto' : 'rd.moneda_pago::text, -rd.monto_pagado'},
              ${esArq ? '1' : `CASE WHEN rd.moneda_pago = 'ARS' THEN 1 ELSE ${sqlCotizacionBlueVenta('rd.fecha')} END`},
              2, rd.created_at
       FROM reposiciones_deuda rd
       JOIN inicio i ON rd.fecha::date >= i.desde
       JOIN deudas d ON d.id = rd.deuda_id
       JOIN integrantes it ON it.id = d.integrante_id${esArq ? partesDeArq('rd', 'rd.monto_pagado', "CASE WHEN rd.moneda_pago = 'USD' THEN 'USDC' ELSE 'ARS' END") : ''}
       WHERE rd.anulada_at IS NULL AND rd.origen_fondos = '${cuenta}'
       UNION ALL
       SELECT t.id::text, 'TRANSFERENCIA', t.fecha,
              (CASE WHEN t.origen = '${cuenta}' THEN 'A ' ELSE 'Desde ' END) ||
              (CASE (CASE WHEN t.origen = '${cuenta}' THEN t.destino ELSE t.origen END)::text
                  WHEN 'CUENTA' THEN 'Mercado Pago'
                  WHEN 'CAJA_AHORRO' THEN 'Efectivo'
                  WHEN 'AHORRO' THEN 'Caja de Ahorro'
                  WHEN 'ARQ' THEN 'ARQ'
               END) || COALESCE(' · ' || t.descripcion, ''),
              'ARS', CASE WHEN t.origen = '${cuenta}' THEN -t.monto ELSE t.monto END,
              1, CASE WHEN t.origen = '${cuenta}' THEN 2 ELSE 1 END, t.created_at
       FROM transferencias_cuenta t
       WHERE t.origen = '${cuenta}' OR t.destino = '${cuenta}'
     ),
     movimientos AS (
       SELECT *, monto_original * tipo_cambio AS monto FROM movimientos_originales
     )`;
}

export interface SaldoEnPesos {
    total: number;
    // Hay movimientos en USD que no se pudieron pasar a pesos (no hay
    // ninguna cotización guardada hasta su fecha) y por eso no están en "total".
    faltaCotizacion: boolean;
}

async function getSaldo(cuenta: CuentaDeSaldo): Promise<SaldoEnPesos | null> {
    const { rows } = await pool.query(
        `WITH ${sqlMovimientos(cuenta)}
     SELECT
       (SELECT desde FROM inicio) AS desde,
       COALESCE((SELECT SUM(monto) FROM movimientos), 0) AS total,
       EXISTS (SELECT 1 FROM movimientos WHERE monto IS NULL) AS falta_cotizacion`
    );
    const row = rows[0];
    if (!row || row.desde === null) return null; // todavía no tiene saldo inicial
    return { total: Number(row.total), faltaCotizacion: row.falta_cotizacion };
}

// "Plata disponible en cuenta": saldo inicial + pagos de clientes + ingresos
// manuales − gastos pagados con la cuenta − reposiciones de deuda − retiros
// manuales (ver sqlMovimientos).
export function getDisponibleEnCuenta(): Promise<SaldoEnPesos | null> {
    return getSaldo('CUENTA');
}

// "Efectivo" (en la base sigue siendo 'CAJA_AHORRO'): saldo inicial + ingresos
// manuales − retiros manuales − gastos pagados con el efectivo (ver
// sqlMovimientos). Un gasto en USD no puede salir de él (ver validarOrigenFondos).
export function getEfectivo(): Promise<SaldoEnPesos | null> {
    return getSaldo('CAJA_AHORRO');
}

// "Caja de Ahorro" (valor 'AHORRO'): una cuenta aparte de Efectivo, con su
// propio saldo inicial (cero) e historial. También sólo en pesos.
export function getCajaDeAhorro(): Promise<SaldoEnPesos | null> {
    return getSaldo('AHORRO');
}

// El historial muestra los movimientos recientes y conserva acceso a los ajustes anteriores.
const MAX_MOVIMIENTOS_SALDO = 10;

// Historial de una cuenta: los movimientos de getSaldo, cada uno con el saldo
// en que dejó la cuenta. El saldo se acumula por fecha del movimiento (a igual
// fecha, primero entra la plata y después sale) sobre TODA la historia.
//
// Lo que se muestra, en cambio, va del registrado más recientemente en Gestik
// al más viejo (created_at), no por su fecha: un movimiento cargado hoy con
// fecha de noviembre aparece arriba. Desempate estable: id, tipo y moneda (un
// gasto de ARQ puede partirse en una parte en pesos y otra en USDC).
const ORDEN_REGISTRO = 'created_at DESC, id DESC, tipo, moneda_original';

async function getMovimientos(cuenta: CuentaDeSaldo): Promise<MovimientoSaldo[]> {
    const { rows } = await pool.query(
        `WITH ${sqlMovimientos(cuenta)},
     con_saldo AS (
       SELECT *, ${cuenta === 'ARQ' ? 'moneda_original' : "'ARS'"} AS moneda_saldo,
              SUM(monto) OVER (
                ${cuenta === 'ARQ' ? 'PARTITION BY moneda_original' : ''}
                ORDER BY fecha, orden, created_at, id
                ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
              ) AS saldo,
              ROW_NUMBER() OVER (ORDER BY ${ORDEN_REGISTRO}) AS reciente
       FROM movimientos
     )
     SELECT cs.*, x.usd_convertidos, x.arq_cotizacion, x.programado
     FROM con_saldo cs
     LEFT JOIN (
       SELECT id, ARRAY['GASTO_FIJO', 'GASTO'] AS tipos, monto - arq_usdc AS usd_convertidos, arq_cotizacion,
              gasto_fijo_id IS NOT NULL AND vencimiento_id IS NULL AS programado
       FROM gastos WHERE arq_ars IS NOT NULL
       UNION ALL
       SELECT id, ARRAY['RETIRO'], monto - arq_usdc, arq_cotizacion, false
       FROM movimientos_cuenta WHERE arq_ars IS NOT NULL
       UNION ALL
       SELECT id, ARRAY['REPOSICION_DEUDA'], monto_pagado - arq_usdc, arq_cotizacion, false
       FROM reposiciones_deuda WHERE arq_ars IS NOT NULL
     ) x ON cs.moneda_original = 'ARS' AND x.id = cs.id AND cs.tipo = ANY(x.tipos)
     WHERE cs.reciente <= $1 OR cs.tipo = 'AJUSTE_SALDO'
     ORDER BY cs.reciente`,
        [MAX_MOVIMIENTOS_SALDO]
    );
    return rows.map(mapMovimientoSaldo);
}

export function getMovimientosCuenta(): Promise<MovimientoSaldo[]> {
    return getMovimientos('CUENTA');
}

export function getMovimientosEfectivo(): Promise<MovimientoSaldo[]> {
    return getMovimientos('CAJA_AHORRO');
}

export function getMovimientosCajaDeAhorro(): Promise<MovimientoSaldo[]> {
    return getMovimientos('AHORRO');
}

export async function getSaldoArq(): Promise<{ ars: number; usdc: number }> {
    const { rows: [saldo] } = await pool.query(
        `WITH ${sqlMovimientos('ARQ')}
         SELECT COALESCE(SUM(monto) FILTER (WHERE moneda_original = 'ARS'), 0) AS ars,
                COALESCE(SUM(monto) FILTER (WHERE moneda_original = 'USDC'), 0) AS usdc
         FROM movimientos`
    );
    return { ars: Number(saldo.ars), usdc: Number(saldo.usdc) };
}

export function getMovimientosArq(): Promise<MovimientoSaldo[]> {
    return getMovimientos('ARQ');
}

// Lo que se movió un día en una cuenta y moneda. Mercado Pago y Caja de Ahorro
// se llevan sólo en pesos; ARQ, en pesos y USDC por separado.
export interface DiaDeCuenta {
    moneda: 'ARS' | 'USDC';
    fecha: string; // "YYYY-MM-DD", puede ser futura
    total: number | null; // null = hay dólares sin cotización
    debitoAutomatico: boolean; // ese día hubo un débito automático de un gasto fijo
}

/**
 * Movimientos por día de una cuenta, del más viejo al más nuevo. Salen de la
 * misma lista que las tarjetas de Balance Mensual, así que suman lo mismo.
 * null = la cuenta todavía no tiene saldo inicial.
 */
export async function getMovimientosPorDia(
    cuenta: CuentaDeSaldo,
    db: Consultable = pool
): Promise<DiaDeCuenta[] | null> {
    const { rows } = await db.query(
        `WITH ${sqlMovimientos(cuenta)}
         SELECT ${cuenta === 'ARQ' ? 'm.moneda_original' : "'ARS'"} AS moneda, m.fecha::text AS fecha,
                SUM(m.monto) AS total, bool_or(m.monto IS NULL) AS falta_cotizacion,
                bool_or(m.tipo = 'GASTO_FIJO' AND g.vencimiento_id IS NULL) AS debito_automatico,
                (SELECT desde FROM inicio) IS NOT NULL AS tiene_inicio
         FROM movimientos m
         LEFT JOIN gastos g ON m.tipo = 'GASTO_FIJO' AND g.id = m.id
         GROUP BY 1, 2
         ORDER BY 2`
    );
    if (cuenta !== 'ARQ' && !rows[0]?.tiene_inicio) return null;
    return rows.map((r) => ({
        moneda: r.moneda,
        fecha: r.fecha,
        total: r.falta_cotizacion ? null : Number(r.total),
        debitoAutomatico: r.debito_automatico,
    }));
}
