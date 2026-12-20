import { MovimientoSaldo } from '../types';
import { formatCurrency } from '@/lib/moneda';
import { cn, formatDate } from '@/lib/utils';

const formatoUsdc = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 6 });

export function formatearSaldo(monto: number, moneda: MovimientoSaldo['monedaSaldo']) {
    return moneda === 'USDC' ? `${formatoUsdc.format(monto)} USDC` : formatCurrency(monto, moneda);
}

export function MovimientosTabla({ movimientos }: { movimientos: MovimientoSaldo[] }) {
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
    INGRESO_EXTRAORDINARIO: 'Ingreso extraordinario',
    GASTO_FIJO: 'Gasto fijo',
    GASTO: 'Gasto suelto',
    REPOSICION_DEUDA: 'Reposición de deuda',
};
