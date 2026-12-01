// src/features/gastos/components/gastos-fijos-total.tsx
import { GastosFijosDelMes } from '../services';
import type { CotizacionCripto } from '@/lib/cotizacion-cripto';
import { Card, CardContent } from '@/components/ui/card';
import { formatCurrency } from '@/lib/moneda';
import { FRECUENCIA_GASTO_LABELS } from '@/lib/constants';
import { numeroDeCuota } from '../cuotas';

// "26/11 08:59" en hora argentina (igual en el servidor de Vercel, que corre en UTC).
function fechaHoraArgentina(iso: string): string {
    return new Date(iso).toLocaleString('es-AR', {
        timeZone: 'America/Argentina/Buenos_Aires',
        day: '2-digit',
        month: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
    });
}

/** "Dólar cripto venta $ 1.762,96 (26/11 08:59): estimación del costo de ARQ" — también como tooltip en la tabla. */
export function textoCotizacionArq(c: CotizacionCripto): string {
    return `Dólar cripto venta ${formatCurrency(c.venta, 'ARS')} (${fechaHoraArgentina(c.actualizadaAt)}): estimación del costo de comprar los dólares en ARQ${c.desactualizada ? '. Desactualizada: DolarAPI no respondió y se usa el último valor guardado' : ''}`;
}

// USD de los gastos fijos anuales que no se pudieron pasar a pesos (sin cotización).
function usdAnualesSinConvertir(delMes: GastosFijosDelMes): number {
    const total = delMes.anuales.filter((g) => g.montoArs === null).reduce((s, g) => s + g.monto, 0);
    return Math.round(total * 100) / 100;
}

// Aviso común: con qué cotización se estimaron los USD (dólar cripto venta,
// como costo aproximado de ARQ), si está desactualizada, o que no hay ninguna
// y qué quedó afuera del total.
export function NotaCotizacionGastosFijos({
    delMes,
    cotizacion,
}: {
    delMes: GastosFijosDelMes;
    cotizacion: CotizacionCripto | null;
}) {
    const hayUsd = [...delMes.mensuales, ...delMes.anuales].some((g) => g.gastoFijo.moneda === 'USD');
    if (!hayUsd) return null;
    if (!cotizacion) {
        // Mensuales y anuales por separado: los anuales nunca suman al total
        // mensual, así que no se los nombra como "afuera del total" (y si sólo
        // hay anuales en USD no aparece un engañoso "USD 0").
        const anualesUsd = usdAnualesSinConvertir(delMes);
        const partes: string[] = [];
        if (delMes.usdSinConvertir > 0) {
            partes.push(`${formatCurrency(delMes.usdSinConvertir, 'USD')} por mes no se pudieron pasar a pesos y no están en el total`);
        }
        if (anualesUsd > 0) {
            partes.push(`los gastos anuales en dólares (${formatCurrency(anualesUsd, 'USD')} por año) tampoco se pudieron pasar a pesos`);
        }
        return (
            <p className="text-xs text-amber-500">
                Cotización del dólar cripto no disponible: {partes.join('; ')}.
            </p>
        );
    }
    return (
        <p className={cotizacion.desactualizada ? 'text-xs text-amber-500' : 'text-xs text-muted-foreground'}>
            {cotizacion.desactualizada ? 'Cotización desactualizada. ' : ''}
            USD estimados con el dólar cripto venta ({formatCurrency(cotizacion.venta, 'ARS')}, actualizado{' '}
            {fechaHoraArgentina(cotizacion.actualizadaAt)}): costo aproximado de comprarlos en ARQ.
        </p>
    );
}

// Franja compacta arriba de la lista de gastos fijos: cuánto suman por mes los
// gastos fijos activos, todo en pesos (los USD estimados con la cotización
// vigente), con el desglose por moneda original, los anuales aparte y la
// aclaración de la cotización — en un solo renglón en escritorio para que la
// lista gane alto. Mismo cálculo que la tarjeta "Gastos Fijos" de Balance
// Mensual (calcularGastosFijosDelMes).
export function GastosFijosTotal({
    delMes,
    cotizacion,
}: {
    delMes: GastosFijosDelMes;
    cotizacion: CotizacionCripto | null;
}) {
    const porMonedaConMonto = delMes.porMoneda.filter((t) => t.total > 0);
    const anualesArs = delMes.anuales.reduce((s, g) => s + (g.montoArs ?? 0), 0);
    const anualesUsdSinCotizacion = usdAnualesSinConvertir(delMes);

    return (
        <Card size="sm" className="py-3">
            <CardContent className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-6">
                <div className="shrink-0">
                    <p className="text-xs font-medium text-muted-foreground">Total de Gastos Fijos por Mes</p>
                    {delMes.mensuales.length ? (
                        <p className="text-2xl font-semibold tracking-tight">
                            {formatCurrency(delMes.totalMensualArs, 'ARS')}
                            <span className="ml-1.5 text-xs font-normal text-muted-foreground">ARS</span>
                        </p>
                    ) : (
                        <p className="text-sm text-muted-foreground">No hay gastos fijos mensuales activos.</p>
                    )}
                </div>

                {(porMonedaConMonto.length > 1 || delMes.anuales.length > 0) && (
                    <div className="space-y-0.5 text-sm text-muted-foreground sm:border-l sm:pl-6">
                        {porMonedaConMonto.length > 1 && (
                            <p>{porMonedaConMonto.map((t) => formatCurrency(t.total, t.moneda)).join(' + ')}</p>
                        )}
                        {delMes.anuales.length > 0 && (
                            <p>
                                Más gastos anuales: {formatCurrency(anualesArs, 'ARS')}
                                {anualesUsdSinCotizacion > 0 && ` + ${formatCurrency(anualesUsdSinCotizacion, 'USD')} sin cotización`} por año
                            </p>
                        )}
                    </div>
                )}

                <div className="sm:ml-auto sm:max-w-sm sm:text-right">
                    <NotaCotizacionGastosFijos delMes={delMes} cotizacion={cotizacion} />
                </div>
            </CardContent>
        </Card>
    );
}

// Detalle (modal de Balance Mensual → Gastos Fijos): cada gasto fijo del mes
// con su monto original y el equivalente en pesos.
export function DetalleGastosFijos({
    delMes,
    cotizacion,
}: {
    delMes: GastosFijosDelMes;
    cotizacion: CotizacionCripto | null;
}) {
    if (delMes.mensuales.length === 0 && delMes.anuales.length === 0) {
        return <p className="text-sm text-muted-foreground">No hay gastos fijos activos este mes.</p>;
    }
    const filas = [...delMes.mensuales, ...delMes.anuales];
    return (
        <div className="space-y-2">
            <table className="w-full text-sm">
                <thead>
                    <tr className="text-left text-muted-foreground border-b">
                        <th className="pb-2 font-medium">Gasto Fijo</th>
                        <th className="pb-2 font-medium">Frecuencia</th>
                        <th className="pb-2 font-medium text-right">Monto</th>
                        <th className="pb-2 font-medium text-right">En Pesos</th>
                    </tr>
                </thead>
                <tbody>
                    {filas.map(({ gastoFijo: g, monto, montoArs }) => (
                        <tr key={g.id} className="border-b last:border-0">
                            <td className="py-2">{g.nombre}</td>
                            <td className="py-2 text-muted-foreground">
                                {FRECUENCIA_GASTO_LABELS[g.frecuencia]}
                                {g.cuotas !== null && (
                                    <p className="text-xs">
                                        Cuota {numeroDeCuota(g.fechaInicio, delMes.mes)} de {g.cuotas}
                                    </p>
                                )}
                                {g.frecuencia === 'ANUAL' && <p className="text-xs">no suma al total mensual</p>}
                            </td>
                            <td className="py-2 text-right whitespace-nowrap">{formatCurrency(monto, g.moneda)}</td>
                            <td className="py-2 text-right whitespace-nowrap font-medium">
                                {montoArs !== null ? (
                                    <>
                                        {g.moneda === 'USD' && '≈ '}
                                        {formatCurrency(montoArs, 'ARS')}
                                    </>
                                ) : (
                                    <span className="text-amber-500">Sin cotización</span>
                                )}
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
            <NotaCotizacionGastosFijos delMes={delMes} cotizacion={cotizacion} />
        </div>
    );
}
