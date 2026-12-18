'use client';

import { Info } from 'lucide-react';
import { StatusBadge } from '@/components/shared/status-badge';
import { Button } from '@/components/ui/button';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from '@/components/ui/dialog';
import { inicioPeriodoDelCargo } from '@/features/services/calendario';
import { formatCurrency } from '@/lib/moneda';
import { dateToSqlDateString, formatDate } from '@/lib/utils';
import { calcularEstadoCargo, nombreServicio, restanteDeCargo } from '../services';
import type { Cargo } from '../types';

/** "YYYY-MM-DD" en que empieza el período propio del cargo (misma regla que Servicios). */
export function inicioPeriodo({
    periodo,
    vencimiento,
    cobraAlFinalizar,
}: Pick<Cargo, 'periodo' | 'vencimiento' | 'cobraAlFinalizar'>): string {
    return inicioPeriodoDelCargo(
        {
            periodo: dateToSqlDateString(new Date(periodo)),
            vencimiento: dateToSqlDateString(new Date(vencimiento)),
        },
        cobraAlFinalizar
    );
}

/** Todo lo del cargo, con su vencimiento (que no tiene columna en la tabla). */
export function DetalleCargoDialog({ cargo }: { cargo: Cargo }) {
    const { monto, montoCubierto, moneda, vencimiento } = cargo;
    const datos = [
        ['Inicio del período', formatDate(inicioPeriodo(cargo))],
        ['Vencimiento', formatDate(vencimiento)],
        ['Monto', formatCurrency(monto, moneda)],
        ['Cubierto', formatCurrency(montoCubierto, moneda)],
        ['Restante', formatCurrency(restanteDeCargo(cargo), moneda)],
    ];
    return (
        <Dialog>
            <DialogTrigger
                render={
                    <Button variant="ghost" size="icon" aria-label="Ver detalle del cargo" title="Ver detalle">
                        <Info className="h-4 w-4" />
                    </Button>
                }
            />
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>Detalle del Cargo</DialogTitle>
                    <DialogDescription>
                        {cargo.clienteNombre} · {nombreServicio(cargo)}
                    </DialogDescription>
                </DialogHeader>
                <dl className="divide-y text-sm">
                    {datos.map(([nombre, valor]) => (
                        <div key={nombre} className="flex items-center justify-between gap-4 py-2">
                            <dt className="text-muted-foreground">{nombre}</dt>
                            <dd className="font-medium tabular-nums">{valor}</dd>
                        </div>
                    ))}
                    <div className="flex items-center justify-between gap-4 py-2">
                        <dt className="text-muted-foreground">Estado</dt>
                        <dd>
                            <StatusBadge value={calcularEstadoCargo(monto, montoCubierto, vencimiento)} />
                        </dd>
                    </div>
                </dl>
            </DialogContent>
        </Dialog>
    );
}
