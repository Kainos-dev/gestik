// src/features/balance-mensual/types.ts
import { Moneda } from '@/lib/moneda';

// Reparto del Facturado de un mes en sueldos (30%) / cuenta de gastos
// fijos y deudas (30%) / ahorro (40%) — ver calcularReparto en services.ts.
// "facturadoArs"/"facturadoUsd" quedan congelados al momento de generarse
// (no se recalculan después). Todo el reparto es en pesos: lo facturado en
// USD se pasa a pesos con el blue venta (facturadoUsdEnArs) antes de
// repartir, así que sueldosUsd/gastosDeudasUsd quedan en 0 (las columnas
// siguen existiendo por los repartos anteriores a la conversión automática).
export interface RepartoMensual {
    id: string;
    mes: Date;
    facturadoArs: number;
    facturadoUsd: number;
    facturadoUsdEnArs: number; // facturadoUsd ya pasado a pesos (blue venta) — 0 en repartos viejos sin USD
    tipoCambio: number | null; // promedio efectivo usado para los USD (facturadoUsdEnArs / facturadoUsd)
    sueldosArs: number;
    sueldosUsd: number;
    gastosDeudasArs: number;
    gastosDeudasUsd: number;
    ahorroMesArs: number;
    porcentajeSueldos: number; // con el que se calculó este reparto (en puntos: 30 = 30%)
    createdAt: Date;
}

export function mapRepartoMensual(row: {
    id: RepartoMensual['id'];
    mes: RepartoMensual['mes'];
    facturado_ars: string;
    facturado_usd: string;
    facturado_usd_en_ars: string;
    tipo_cambio: string | null;
    sueldos_ars: string;
    sueldos_usd: string;
    gastos_deudas_ars: string;
    gastos_deudas_usd: string;
    ahorro_mes_ars: string;
    porcentaje_sueldos: string;
    created_at: RepartoMensual['createdAt'];
}): RepartoMensual {
    return {
        id: row.id,
        mes: row.mes,
        facturadoArs: Number(row.facturado_ars),
        facturadoUsd: Number(row.facturado_usd),
        facturadoUsdEnArs: Number(row.facturado_usd_en_ars),
        tipoCambio: row.tipo_cambio !== null ? Number(row.tipo_cambio) : null,
        sueldosArs: Number(row.sueldos_ars),
        sueldosUsd: Number(row.sueldos_usd),
        gastosDeudasArs: Number(row.gastos_deudas_ars),
        gastosDeudasUsd: Number(row.gastos_deudas_usd),
        ahorroMesArs: Number(row.ahorro_mes_ars),
        porcentajeSueldos: Number(row.porcentaje_sueldos),
        createdAt: row.created_at,
    };
}

// Mes que todavía no tiene reparto generado (ver getMesesPendientesDeReparto
// en queries.ts). Normalmente se genera solo; sólo si usdSinCotizacion > 0
// (USD que no se pudieron pasar a pesos porque no había ninguna cotización
// guardada) hace falta cargar el tipo de cambio a mano.
export interface MesPendienteDeReparto {
    mes: Date;
    facturadoArs: number;
    facturadoUsd: number;
    usdSinCotizacion: number;
}

// Un renglón del historial de "Plata disponible en cuenta" o de "Caja de
// ahorro" (ver getMovimientosCuenta/getMovimientosEfectivo en queries.ts).
// "monto" (en pesos) va con signo (+ entra, - sale) y "saldo" es cómo quedó
// la cuenta justo después de este movimiento. Si el movimiento fue en USD,
// "monedaOriginal"/"montoOriginal" dicen cuánto fue en dólares y
// "tipoCambio" con qué blue venta se pasó a pesos; "monto" es null si no
// había cotización guardada para ese día.
export type TipoMovimientoSaldo =
    | 'AJUSTE_SALDO'
    | 'SALDO_INICIAL'
    | 'INGRESO'
    | 'RETIRO'
    | 'TRANSFERENCIA'
    | 'PAGO'
    | 'INGRESO_EXTRAORDINARIO'
    | 'GASTO_FIJO'
    | 'GASTO'
    | 'REPOSICION_DEUDA';

export interface MovimientoSaldo {
    id: string;
    tipo: TipoMovimientoSaldo;
    fecha: Date;
    nombre: string | null;
    monedaOriginal: Moneda | 'USDC';
    monedaSaldo: 'ARS' | 'USDC';
    montoOriginal: number;
    tipoCambio: number | null;
    monto: number | null;
    saldo: number;
    // Pesos que ARQ habría convertido para pagar un gasto fijo en dólares.
    conversionArq: { usd: number; cotizacion: number; programado: boolean } | null;
}

export function mapMovimientoSaldo(row: {
    id: string; tipo: TipoMovimientoSaldo; fecha: Date; nombre: string | null;
    moneda_original: MovimientoSaldo['monedaOriginal']; moneda_saldo: MovimientoSaldo['monedaSaldo'];
    monto_original: string; tipo_cambio: string | null; monto: string | null; saldo: string | null;
    usd_convertidos: string | null; arq_cotizacion: string | null; programado: boolean | null;
}): MovimientoSaldo {
    return {
        id: row.id,
        tipo: row.tipo,
        fecha: row.fecha,
        nombre: row.nombre,
        monedaOriginal: row.moneda_original,
        monedaSaldo: row.moneda_saldo,
        montoOriginal: Number(row.monto_original),
        tipoCambio: row.tipo_cambio !== null ? Number(row.tipo_cambio) : null,
        monto: row.monto !== null ? Number(row.monto) : null,
        saldo: Number(row.saldo),
        conversionArq:
            row.arq_cotizacion === null
                ? null
                : {
                      usd: Number(row.usd_convertidos),
                      cotizacion: Number(row.arq_cotizacion),
                      programado: row.programado === true,
                  },
    };
}
