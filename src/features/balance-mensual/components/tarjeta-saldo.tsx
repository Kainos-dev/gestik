// src/features/balance-mensual/components/tarjeta-saldo.tsx
'use client';

import { ReactNode, useState } from 'react';
import { Info } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

interface TarjetaSaldoProps {
    titulo: string;
    explicacion: string; // tooltip "cómo se calcula"
    align: 'start' | 'end'; // del tooltip — "end" si la tarjeta queda pegada al borde derecho
    children: ReactNode; // valor + pie de la tarjeta
    detalle: ReactNode; // historial de movimientos, ya renderizado en el servidor
    acciones?: ReactNode; // botones extra (ej. ingresar/retirar plata) — no abren el historial
}

// Para un botón dentro de la tarjeta: sus clicks (incluido el diálogo que
// abre, que en el árbol de React sigue colgando de acá) no abren el historial.
export function AccionTarjeta({ children, className }: { children: ReactNode; className?: string }) {
    return (
        <div className={className} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
            {children}
        </div>
    );
}

// Tarjeta grande (más que las KPI de arriba) para un saldo acumulado
// ("Plata disponible en cuenta", "Caja de ahorro"). Clickeable como
// KpiDetalleCard, pero no puede ser un <button>: adentro tiene el trigger
// del tooltip, que ya es un botón — así que es un div con role="button".
export function TarjetaSaldo({ titulo, explicacion, align, children, detalle, acciones }: TarjetaSaldoProps) {
    const [open, setOpen] = useState(false);

    return (
        <>
            <div
                role="button"
                tabIndex={0}
                onClick={() => setOpen(true)}
                onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setOpen(true);
                    }
                }}
                className="h-full cursor-pointer text-left"
            >
                <Card size="sm" className="h-full gap-2 transition-colors hover:bg-muted/50">
                    <CardHeader>
                        <CardTitle className="flex items-center gap-1.5 text-base font-medium text-muted-foreground lg:text-[clamp(1rem,1.8vh,1.25rem)]">
                            {titulo}
                            <Tooltip>
                                <TooltipTrigger
                                    aria-label="Cómo se calcula este número"
                                    className="inline-flex cursor-help text-muted-foreground"
                                    // Que tocar el ícono no abra además el historial.
                                    onClick={(e) => e.stopPropagation()}
                                    onKeyDown={(e) => e.stopPropagation()}
                                >
                                    <Info className="h-4 w-4" />
                                </TooltipTrigger>
                                <TooltipContent align={align}>{explicacion}</TooltipContent>
                            </Tooltip>
                        </CardTitle>
                    </CardHeader>
                    {/* flex-1 + min-h-0: lo que sobre de alto lo toma la lista de últimos
                        movimientos (si hay), sin agrandar la tarjeta. */}
                    <CardContent className="flex min-h-0 flex-1 flex-col gap-1">
                        {children}
                    </CardContent>
                    {/* mt-auto: con la tarjeta más alta (Balance Mensual a pantalla completa) los botones quedan abajo. */}
                    <CardContent className="mt-auto flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs text-muted-foreground">Ver últimos movimientos</p>
                        {acciones && <AccionTarjeta>{acciones}</AccionTarjeta>}
                    </CardContent>
                </Card>
            </div>
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent className="sm:max-w-2xl max-h-[85vh] overflow-y-auto">
                    <DialogHeader>
                        <DialogTitle>{titulo}</DialogTitle>
                        <DialogDescription>
                            Últimos 10 movimientos y ajustes anteriores, del más nuevo al más viejo. &quot;Saldo&quot; es cómo quedó la
                            cuenta después de cada uno.
                        </DialogDescription>
                    </DialogHeader>
                    {detalle}
                </DialogContent>
            </Dialog>
        </>
    );
}
