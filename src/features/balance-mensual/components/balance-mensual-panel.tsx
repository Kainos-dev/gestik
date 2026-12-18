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

const formatoUsdc = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 6 });

function formatearSaldo(monto: number, moneda: MovimientoSaldo['monedaSaldo']) {
    return moneda === 'USDC' ? `${formatoUsdc.format(monto)} USDC` : formatCurrency(monto, moneda);
}

function MovimientosTabla({ movimientos }: { movimientos: MovimientoSaldo[] }) {
    if (movimientos.length === 0) {
        return <p className="text-sm text-muted-foreground">Todavía no hay movimientos.</p>;
    }

    return (
        <table className="w-full text-sm">
            <thead>
                <tr className="text-left text-muted-foreground border-b">
                    <th className="pb-2 font-medium">Fecha</th>
                    <th className="pb-2 font-medium">Movimiento</th>
                    <th className="pb-2 font-medium text-right">Monto</th>
                    <th className="pb-2 font-medium text-right">Saldo</th>
                </tr>
            </thead>
            <tbody>
                {movimientos.map((m) => (
                    <tr key={`${m.id}-${m.monedaSaldo}`} className="border-b last:border-0">
                        <td className="py-2 pr-3 whitespace-nowrap">{formatDate(m.fecha)}</td>
                        <td className="py-2">
                            {m.nombre}
                            <p className="text-xs text-muted-foreground">
                                {TIPO_MOVIMIENTO_LABELS[m.tipo]}
                                {m.conversionArq &&
                                    ` · Conversión estimada${m.conversionArq.programado ? ', según la programación' : ''} (sin confirmar)`}
                            </p>
                        </td>
                        <td
                            className={cn(
                                'py-2 text-right whitespace-nowrap',
                                m.montoOriginal >= 0 ? 'text-green-500' : 'text-red-500',
                            )}
                        >
                            {m.monto === null ? (
                                <span className="text-muted-foreground">Sin cotización</span>
                            ) : (
                                <>
                                    {m.monto >= 0 ? '+' : ''}
                                    {formatearSaldo(m.monto, m.monedaSaldo)}
                                </>
                            )}
                            {m.conversionArq && (
                                <p className="text-xs font-normal text-muted-foreground">
                                    {formatCurrency(m.conversionArq.usd, 'USD')} ×{' '}
                                    {formatCurrency(m.conversionArq.cotizacion, 'ARS')}
                                </p>
                            )}
                            {/* Pagado en dólares: cuánto fue y con qué blue venta se pasó a pesos. */}
                            {m.monedaOriginal === 'USD' && (
                                <p className="text-xs font-normal text-muted-foreground">
                                    {formatCurrency(Math.abs(m.montoOriginal), 'USD')}
                                    {m.tipoCambio !== null && <> × {formatCurrency(m.tipoCambio, 'ARS')}</>}
                                </p>
                            )}
                        </td>
                        <td className="py-2 pl-3 text-right font-medium whitespace-nowrap">
                            {formatearSaldo(m.saldo, m.monedaSaldo)}
                        </td>
                    </tr>
                ))}
            </tbody>
        </table>
    );
}

const TIPO_MOVIMIENTO_LABELS: Record<MovimientoSaldo['tipo'], string> = {
    AJUSTE_SALDO: 'Ajuste de Saldo',
    SALDO_INICIAL: 'Saldo inicial',
    INGRESO: 'Ingreso manual',
    RETIRO: 'Retiro manual',
    TRANSFERENCIA: 'Transferencia entre cuentas',
    PAGO: 'Ingreso de cliente',
    GASTO_FIJO: 'Gasto fijo',
    GASTO: 'Gasto suelto',
    REPOSICION_DEUDA: 'Reposición de deuda',
};

// Últimos movimientos dentro de la tarjeta, sólo en escritorio: usa el alto
// que sobra cuando Balance Mensual ocupa toda la pantalla (en una ventana baja
// no queda lugar y no se ve; el historial completo sigue en el modal). Si una
// fila no entra entera, se desvanece en vez de cortarse en seco.
function UltimosMovimientosCompactos({ movimientos }: { movimientos: MovimientoSaldo[] }) {
    if (movimientos.length === 0) return null;
    return (
        // relative + absolute: la lista no suma al alto mínimo de la tarjeta (sólo
        // ocupa el espacio que sobra), así una ventana baja no vuelve a scrollear.
        <div className="relative hidden min-h-0 flex-1 lg:block">
            <div className="absolute inset-0 overflow-hidden pt-2 [mask-image:linear-gradient(to_bottom,black_calc(100%-1.5rem),transparent)]">
                <p className="mb-1 text-xs font-medium text-muted-foreground">Últimos Movimientos</p>
                <ul className="divide-y divide-border/60 text-sm">
                    {movimientos.slice(0, 8).map((m) => (
                        <li key={`${m.id}-${m.monedaSaldo}`} className="flex items-center gap-3 py-1.5">
                            <span className="w-12 shrink-0 text-xs text-muted-foreground">
                                {new Date(m.fecha).toLocaleDateString('es-AR', {
                                    day: '2-digit',
                                    month: '2-digit',
                                    timeZone: 'UTC',
                                })}
                            </span>
                            <span className="min-w-0 flex-1 truncate">{m.nombre}</span>
                            <span
                                className={cn(
                                    'shrink-0 font-medium',
                                    m.montoOriginal >= 0 ? 'text-green-500' : 'text-red-500',
                                )}
                            >
                                {m.monto === null
                                    ? 'Sin cotización'
                                    : `${m.monto >= 0 ? '+' : ''}${formatearSaldo(m.monto, m.monedaSaldo)}`}
                            </span>
                        </li>
                    ))}
                </ul>
            </div>
        </div>
    );
}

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

export function SaldosCuentaYAhorro({
    disponible,
    arq,
    movimientosCuenta,
    movimientosArq,
    cotizacion,
}: {
    disponible: SaldoEnPesos | null;
    arq: { ars: number; usdc: number };
    movimientosCuenta: MovimientoSaldo[];
    movimientosArq: MovimientoSaldo[];
    cotizacion: CotizacionCripto | null;
}) {
    // El mismo cálculo que usa Avisos.
    const capacidad = capacidadArqUsd(arq, cotizacion?.venta ?? null);
    return (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:flex-[2.2_1_0%]">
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
        </div>
    );
}

export function BalanceMensualPanel({
    repartos,
    porcentajesSueldo,
    gastosFijosDelMes,
    cotizacion,
    cajaDeAhorro,
    movimientosAhorro,
}: {
    repartos: RepartoMensual[];
    porcentajesSueldo: PorcentajeSueldo[];
    gastosFijosDelMes: GastosFijosDelMes;
    cajaDeAhorro: SaldoEnPesos | null;
    movimientosAhorro: MovimientoSaldo[];
    cotizacion: CotizacionCripto | null;
}) {
    const ultimoReparto = repartos.length ? repartos[repartos.length - 1] : null;
    const faltaCotizacion = gastosFijosDelMes.usdSinConvertir > 0;

    return (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 lg:flex-[1_1_0%]">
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
                titulo="Efectivo"
                align="end"
                explicacion="Saldo en pesos a partir del saldo inicial, los ingresos de clientes cobrados en efectivo, los ingresos y retiros manuales, las transferencias y los gastos y reposiciones pagados en efectivo."
                detalle={<MovimientosTabla movimientos={movimientosAhorro} />}
                acciones={<AccionesCuenta cuenta="CAJA_AHORRO" />}
            >
                <ValorSaldo saldo={cajaDeAhorro} compacto accion={<AjustarSaldoDialog cuenta="CAJA_AHORRO" ars={cajaDeAhorro?.total ?? null} />} />
                <UltimosMovimientosCompactos movimientos={movimientosAhorro} />
            </TarjetaSaldo>
        </div>
    );
}
