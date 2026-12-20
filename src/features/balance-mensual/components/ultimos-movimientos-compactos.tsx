'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import type { MovimientoSaldo } from '../types';
import { formatearSaldo } from './movimientos-tabla';

// Alto de cada renglón (text-sm + py-1.5 + borde) y del título, en px. La
// lista muestra sólo los renglones que ENTRAN en el alto que sobra en la
// tarjeta: nada se corta ni se esconde con overflow. El historial completo
// sigue en el modal que abre la tarjeta.
const ALTO_RENGLON = 33;
const ALTO_TITULO = 24;
const MAXIMO = 8;

/**
 * Últimos movimientos dentro de la tarjeta, sólo en escritorio. Usa el alto que
 * sobra cuando Balance Mensual ocupa toda la pantalla y muestra tantos
 * movimientos como caben (0 si no hay lugar).
 */
export function UltimosMovimientosCompactos({ movimientos }: { movimientos: MovimientoSaldo[] }) {
    const caja = useRef<HTMLDivElement>(null);
    const [cantidad, setCantidad] = useState(0);

    useLayoutEffect(() => {
        const el = caja.current;
        if (!el) return;
        const medir = () => {
            const lugar = Math.floor((el.clientHeight - ALTO_TITULO) / ALTO_RENGLON);
            setCantidad(Math.max(0, Math.min(MAXIMO, lugar)));
        };
        medir();
        const observador = new ResizeObserver(medir);
        observador.observe(el);
        return () => observador.disconnect();
    }, []);

    if (movimientos.length === 0) return null;
    const visibles = movimientos.slice(0, cantidad);
    return (
        // relative + absolute: la lista no suma al alto mínimo de la tarjeta (sólo
        // usa el espacio que sobra) y se mide ese espacio, no el de su contenido.
        <div ref={caja} className="relative hidden min-h-0 flex-1 lg:block" data-ultimos-movimientos>
            {visibles.length > 0 && (
                <div className="absolute inset-x-0 top-0 pt-2">
                    <p className="mb-1 text-xs font-medium text-muted-foreground">Últimos Movimientos</p>
                    <ul className="divide-y divide-border/60 text-sm">
                        {visibles.map((m) => (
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
            )}
        </div>
    );
}
