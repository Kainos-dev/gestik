// src/features/balance-mensual/components/balance-mensual-panel.tsx
import type { ReactNode } from 'react';
import { MovimientoSaldo, RepartoMensual } from '../types';
import type { SaldoEnPesos } from '../queries';
import type { PorcentajeSueldo } from '../services';
import { KpiDetalleCard } from '@/features/dashboard/components/kpi-detalle-card';
import { capacidadArqUsd, redondearCapacidad } from '../arq';
import { GastosFijosDelMes } from '@/features/gastos/services';
import { DetalleGastosFijos } from '@/features/gastos/components/gastos-fijos-total';
import type { CotizacionCripto } from '@/lib/cotizacion-cripto';
import { formatCurrency } from '@/lib/moneda';
import { cn, formatDate } from '@/lib/utils';
import { AjustarSaldoDialog } from './ajustar-saldo-dialog';
import { AccionTarjeta, TarjetaSaldo } from './tarjeta-saldo';
import { AccionesCuenta } from './movimiento-cuenta-dialog';
import { TarjetaSueldos } from './tarjeta-sueldos';
import { MovimientosTabla, formatearSaldo } from './movimientos-tabla';
import { UltimosMovimientosCompactos } from './ultimos-movimientos-compactos';

// El importe a la izquierda y la acción ("Ajustar Saldo") a la derecha, en el
// mismo renglón. Si en un celular no entran, la acción baja y sigue a la derecha.
function ValorSaldo({ saldo, compacto, accion }: { saldo: SaldoEnPesos | null; compacto?: boolean; accion?: ReactNode }) {
    return (
        <>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <p className={cn("min-w-0 text-3xl font-semibold", !compacto && "lg:text-[clamp(2.25rem,5vh,3.75rem)]")}>
                    {saldo !== null ? formatCurrency(saldo.total, 'ARS') : '—'}
                </p>
                {accion && <AccionTarjeta className="ml-auto shrink-0">{accion}</AccionTarjeta>}
            </div>
            {saldo?.faltaCotizacion && (
                <p className="text-xs text-amber-500">
                    Hay movimientos en dólares sin cotización guardada que no se están contando.
                </p>
            )}
        </>
    );
}

// Tercer renglón de Balance Mensual: Mercado Pago, ARQ y Efectivo.
export function SaldosCuentaYAhorro({
    disponible,
    arq,
    efectivo,
    movimientosCuenta,
    movimientosArq,
    movimientosEfectivo,
    cotizacion,
}: {
    disponible: SaldoEnPesos | null;
    arq: { ars: number; usdc: number };
    efectivo: SaldoEnPesos | null;
    movimientosCuenta: MovimientoSaldo[];
    movimientosArq: MovimientoSaldo[];
    movimientosEfectivo: MovimientoSaldo[];
    cotizacion: CotizacionCripto | null;
}) {
    // El mismo cálculo que usa Avisos.
    const capacidad = capacidadArqUsd(arq, cotizacion?.venta ?? null);
    return (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3 lg:min-h-0 lg:flex-[1.5_1_0%]">
            <TarjetaSaldo
                titulo="Dinero en Mercado Pago"
                align="start"
                explicacion="Incluye ingresos de clientes cobrados en Mercado Pago, gastos y reposiciones pagados desde Mercado Pago, y movimientos manuales y transferencias. Los movimientos en dólares conservan la conversión al dólar blue venta de su fecha."
                detalle={<MovimientosTabla movimientos={movimientosCuenta} />}
                acciones={<AccionesCuenta cuenta="CUENTA" />}
            >
                <ValorSaldo saldo={disponible} accion={<AjustarSaldoDialog cuenta="CUENTA" ars={disponible?.total ?? null} />} />
                <UltimosMovimientosCompactos movimientos={movimientosCuenta} />
            </TarjetaSaldo>
            <TarjetaSaldo
                titulo="Dinero en ARQ"
                align="end"
                explicacion="Saldos reales en pesos y en USDC, incluidos los ingresos de clientes cobrados en ARQ. El equivalente en dólares suma los USDC y los pesos pasados al dólar cripto venta (lo que cuesta comprar cada dólar), porque ARQ convierte los pesos al pagar un servicio en dólares. Es el mismo dinero, no uno adicional: no son dólares comprados, cambia con la cotización y no incluye comisiones."
                detalle={<MovimientosTabla movimientos={movimientosArq} />}
                acciones={<AccionesCuenta cuenta="ARQ" />}
            >
                <ValorSaldo saldo={{ total: arq.ars, faltaCotizacion: false }} accion={<AjustarSaldoDialog cuenta="ARQ" ars={arq.ars} usdc={arq.usdc} />} />
                {arq.usdc !== 0 && <p className="text-sm font-medium">{formatearSaldo(arq.usdc, 'USDC')}</p>}
                <p className="text-sm text-muted-foreground">
                    {capacidad === null
                        ? 'Equivalente en dólares: sin cotización cripto'
                        : `Equivale en total a ≈ ${formatCurrency(redondearCapacidad(capacidad), 'USD')} (estimado)`}
                    {cotizacion && (
                        <span className={cn('block text-xs', cotizacion.desactualizada && 'text-amber-500')}>
                            Cripto venta: {formatCurrency(cotizacion.venta, 'ARS')}
                            {cotizacion.desactualizada && ' (desactualizada)'}
                        </span>
                    )}
                </p>
                <UltimosMovimientosCompactos movimientos={movimientosArq} />
            </TarjetaSaldo>
            <TarjetaSaldo
                titulo="Efectivo"
                align="end"
                explicacion="Saldo en pesos a partir del saldo inicial, los ingresos cobrados en efectivo, los ingresos y retiros manuales, las transferencias y los gastos y reposiciones pagados en efectivo."
                detalle={<MovimientosTabla movimientos={movimientosEfectivo} />}
                acciones={<AccionesCuenta cuenta="CAJA_AHORRO" />}
            >
                <ValorSaldo saldo={efectivo} accion={<AjustarSaldoDialog cuenta="CAJA_AHORRO" ars={efectivo?.total ?? null} />} />
                <UltimosMovimientosCompactos movimientos={movimientosEfectivo} />
            </TarjetaSaldo>
        </div>
    );
}

export function BalanceMensualPanel({
    repartos,
    porcentajesSueldo,
    gastosFijosDelMes,
    cotizacion,
    cajaDeAhorro,
    movimientosCajaDeAhorro,
}: {
    repartos: RepartoMensual[];
    porcentajesSueldo: PorcentajeSueldo[];
    gastosFijosDelMes: GastosFijosDelMes;
    cajaDeAhorro: SaldoEnPesos | null;
    movimientosCajaDeAhorro: MovimientoSaldo[];
    cotizacion: CotizacionCripto | null;
}) {
    const ultimoReparto = repartos.length ? repartos[repartos.length - 1] : null;
    const faltaCotizacion = gastosFijosDelMes.usdSinConvertir > 0;

    return (
        // Segundo renglón: Sueldos, Gastos Fijos y Caja de Ahorro.
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3 lg:min-h-0 lg:flex-[1.5_1_0%]">
            <TarjetaSueldos reparto={ultimoReparto} porcentajes={porcentajesSueldo} />
            <KpiDetalleCard
                label="Gastos Fijos (por Mes)"
                value={
                    formatCurrency(gastosFijosDelMes.totalMensualArs, 'ARS') +
                    (faltaCotizacion ? ' + USD sin cotización' : '')
                }
                descripcion="Gastos fijos activos de este mes, en pesos. Los que están en dólares se estiman con el dólar cripto venta, como aproximación de lo que cuesta comprarlos en ARQ, y se actualizan solos con cada cotización; el monto original en USD no cambia. Los anuales se muestran pero no suman al total mensual."
            >
                <DetalleGastosFijos delMes={gastosFijosDelMes} cotizacion={cotizacion} />
            </KpiDetalleCard>
            <TarjetaSaldo
                titulo="Caja de Ahorro"
                align="end"
                explicacion="Cuenta propia en pesos, aparte de Efectivo. Arranca en cero y suma sus ingresos manuales, los ingresos extraordinarios y cobros que se acreditan en ella y las transferencias; resta los retiros, gastos y reposiciones pagados desde ella."
                detalle={<MovimientosTabla movimientos={movimientosCajaDeAhorro} />}
                acciones={<AccionesCuenta cuenta="AHORRO" />}
            >
                <ValorSaldo saldo={cajaDeAhorro} accion={<AjustarSaldoDialog cuenta="AHORRO" ars={cajaDeAhorro?.total ?? null} />} />
                <UltimosMovimientosCompactos movimientos={movimientosCajaDeAhorro} />
            </TarjetaSaldo>
        </div>
    );
}
