// Reúne lo que muestra Gestión General. Sólo lee: los cálculos están en
// resumen.ts, y lo que ya existe en otras secciones (saldos de los cargos,
// vencimientos, calendario de cobros) se reutiliza en vez de repetirse acá.
import { pool } from '@/lib/db';
import { getUltimaCotizacionCripto, type CotizacionCripto } from '@/lib/cotizacion-cripto';
import { sqlCotizacionBlueVenta } from '@/lib/cotizacion-dolar';
import { getCargosDelRequest } from '@/features/cargos/queries';
import { calcularEstadoCargo } from '@/features/cargos/services';
import { cobrosProyectadosEnMes } from '@/features/dashboard/proyeccion';
import { getTotalesDeudas } from '@/features/deudas/queries';
import { REPOSICIONES_A_REVISAR, REPOSICIONES_DE_CONVERSION } from '@/features/deudas/services';
import { getGastosFijosDelRequest } from '@/features/gastos/queries';
import { pagosPendientes, pagosSinGenerar, sumarDias } from '@/features/gastos/vencimientos';
import { hoyEnArgentina } from '@/features/services/calendario';
import { getServiciosDelRequest } from '@/features/services/queries';
import { dateToSqlDateString } from '@/lib/utils';
import type { Moneda } from '@/lib/moneda';
import { sumarMeses, sumarPorMoneda, ultimoDiaDelMes, type Movimiento, type PorMoneda } from './resumen';

// Hasta 12 meses de análisis, sus 12 anteriores para comparar, y el resto para
// poder elegir un mes más viejo.
const MESES_DE_HISTORIA = 36;
const MESES_PROYECTADOS = 3;
const DIAS_CONTRATOS_POR_TERMINAR = 90;

export interface MesProyectado {
    mes: string; // "YYYY-MM"
    contratado: PorMoneda; // cargos ya generados + cobros que se van a generar
    gastosFijos: PorMoneda; // pagos programados, en su fecha real
}

export interface DatosGestion {
    hoy: string;
    movimientos: Movimiento[];
    blue: { venta: number; fecha: string } | null; // para lo pendiente y lo futuro de clientes
    cripto: CotizacionCripto | null; // para los gastos fijos futuros en dólares
    porCobrar: { vencido: PorMoneda; porVencer: PorMoneda };
    gastosSinPagar: PorMoneda; // vencimientos manuales de hoy o anteriores: obligaciones, no pagos
    proyeccion: MesProyectado[];
    recurrente: PorMoneda;
    contratosPorTerminar: { id: string; cliente: string; fechaFin: string; precio: number; moneda: Moneda }[];
    deudaConIntegrantes: PorMoneda;
}

async function getMovimientos(hoy: string): Promise<Movimiento[]> {
    const { rows } = await pool.query(
        // Los días se toman en UTC, como en el resto de la app: las fechas elegidas
        // se guardan a medianoche UTC.
        `WITH movimientos AS (
           SELECT 'INGRESO' AS concepto, p.id, (p.fecha AT TIME ZONE 'UTC')::date AS dia,
                  c.id AS grupo, c.nombre, c.color,
                  COALESCE(p.moneda_pago, p.moneda)::text AS moneda, COALESCE(p.monto_pagado, p.monto) AS monto,
                  false AS automatico, NULL::numeric AS cotizacion_arq
           FROM pagos p JOIN clientes c ON c.id = p.cliente_id
           UNION ALL
           SELECT 'EXTRAORDINARIO', ic.id, ic.fecha, i.id, i.concepto || ' · ' || i.persona, NULL,
                  COALESCE(ic.moneda_recibida, ic.moneda)::text, COALESCE(ic.monto_recibido, ic.monto), false, NULL
           FROM ingresos_extraordinarios_cobros ic JOIN ingresos_extraordinarios i ON i.id = ic.ingreso_id
           UNION ALL
           SELECT 'GASTO', g.id, (g.fecha AT TIME ZONE 'UTC')::date, g.categoria::text, g.descripcion, NULL,
                  g.moneda::text, g.monto, g.gasto_fijo_id IS NOT NULL AND g.vencimiento_id IS NULL, g.arq_cotizacion
           FROM gastos g
           UNION ALL
           SELECT 'DEVOLUCION', r.id, (r.fecha AT TIME ZONE 'UTC')::date, d.id, d.descripcion, NULL,
                  r.moneda_pago::text, r.monto_pagado, false, r.arq_cotizacion
           FROM reposiciones_deuda r JOIN deudas d ON d.id = r.deuda_id
           WHERE r.anulada_at IS NULL
           UNION ALL
           SELECT 'FACTURADO', k.id, (k.vencimiento AT TIME ZONE 'UTC')::date, c.id, c.nombre, c.color,
                  k.moneda::text, k.monto, false, NULL
           FROM cargos k JOIN clientes c ON c.id = k.cliente_id
           WHERE k.retirado_at IS NULL
         )
         SELECT m.*, m.dia::text AS dia,
                CASE WHEN m.moneda = 'ARS' THEN 1
                     ELSE COALESCE(m.cotizacion_arq, ${sqlCotizacionBlueVenta('LEAST(m.dia, $2::date)')}) END AS tipo_cambio
         FROM movimientos m
         WHERE m.dia >= $1::date
         ORDER BY m.dia, m.id`,
        [`${sumarMeses(hoy.slice(0, 7), -MESES_DE_HISTORIA)}-01`, hoy]
    );
    return rows.map((r) => ({
        id: r.id,
        concepto: r.concepto,
        dia: r.dia,
        grupo: r.grupo,
        nombre: r.nombre,
        color: r.color,
        moneda: r.moneda,
        monto: Number(r.monto),
        tipoCambio: r.tipo_cambio === null ? null : Number(r.tipo_cambio),
        automatico: r.automatico,
        cotizacionArq: r.cotizacion_arq !== null,
        tratamiento:
            r.concepto !== 'DEVOLUCION'
                ? 'NORMAL'
                : REPOSICIONES_DE_CONVERSION.includes(r.id)
                  ? 'CONVERSION'
                  : REPOSICIONES_A_REVISAR.includes(r.id)
                    ? 'A_REVISAR'
                    : 'NORMAL',
    }));
}

async function getBlue(hoy: string): Promise<DatosGestion['blue']> {
    const { rows } = await pool.query(
        `SELECT venta, fecha::text AS fecha FROM cotizaciones_dolar_blue
         WHERE fecha <= $1::date ORDER BY fecha DESC LIMIT 1`,
        [hoy]
    );
    return rows[0] ? { venta: Number(rows[0].venta), fecha: rows[0].fecha } : null;
}

export async function getDatosGestion(): Promise<DatosGestion> {
    const hoy = hoyEnArgentina();
    const [movimientos, blue, cripto, cargos, gastosFijos, servicios, deudas] = await Promise.all([
        getMovimientos(hoy),
        getBlue(hoy),
        getUltimaCotizacionCripto(),
        getCargosDelRequest(),
        getGastosFijosDelRequest(),
        getServiciosDelRequest(),
        getTotalesDeudas(),
    ]);

    // ─── Hoy ────────────────────────────────────────────────────────────────
    const saldos = cargos
        .map((c) => ({
            moneda: c.moneda,
            monto: c.monto - c.montoCubierto,
            vencido: calcularEstadoCargo(c.monto, c.montoCubierto, c.vencimiento, hoy) === 'VENCIDO',
        }))
        .filter((c) => c.monto > 0);

    const activos = servicios.filter((s) => s.estadoEfectivo === 'ACTIVO' && s.proximoCobro !== null);
    const limite = sumarDias(hoy, DIAS_CONTRATOS_POR_TERMINAR);

    // ─── Próximos meses ─────────────────────────────────────────────────────
    const recurrentes = servicios.filter((s) => s.estado === 'ACTIVO' && s.frecuencia !== 'UNICO');
    const meses = Array.from({ length: MESES_PROYECTADOS }, (_, i) => sumarMeses(hoy.slice(0, 7), i + 1));
    const pagos = gastosFijos.flatMap((g) => pagosSinGenerar(g, ultimoDiaDelMes(meses[meses.length - 1])));

    return {
        hoy,
        movimientos,
        blue,
        cripto,
        porCobrar: {
            vencido: sumarPorMoneda(saldos.filter((c) => c.vencido)),
            porVencer: sumarPorMoneda(saldos.filter((c) => !c.vencido)),
        },
        gastosSinPagar: sumarPorMoneda(gastosFijos.flatMap((g) => pagosPendientes(g, hoy))),
        proyeccion: meses.map((mes) => ({
            mes,
            contratado: sumarPorMoneda([
                ...cargos.filter((c) => dateToSqlDateString(new Date(c.vencimiento)).startsWith(mes)),
                ...recurrentes.flatMap((s) =>
                    cobrosProyectadosEnMes(s, new Date(`${mes}-01T00:00:00Z`)).map(() => ({
                        moneda: s.moneda,
                        monto: s.precio,
                    }))
                ),
            ]),
            gastosFijos: sumarPorMoneda(pagos.filter((p) => p.vencimiento.startsWith(mes))),
        })),
        recurrente: sumarPorMoneda(
            activos.filter((s) => s.frecuencia === 'MENSUAL').map((s) => ({ moneda: s.moneda, monto: s.precio }))
        ),
        contratosPorTerminar: servicios
            .filter((s) => s.estadoEfectivo === 'ACTIVO' && s.fechaFin !== null && s.fechaFin <= limite)
            .map((s) => ({
                id: s.id,
                cliente: s.clienteNombre ?? '—',
                fechaFin: s.fechaFin!,
                precio: s.precio,
                moneda: s.moneda,
            }))
            .sort((a, b) => a.fechaFin.localeCompare(b.fechaFin)),
        deudaConIntegrantes: sumarPorMoneda(deudas.map((d) => ({ moneda: d.moneda, monto: d.totalPendiente }))),
    };
}
