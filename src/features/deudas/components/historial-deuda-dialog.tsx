// src/features/deudas/components/historial-deuda-dialog.tsx
'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { anularReposicion, restaurarReposicion } from '../actions';
import { REPOSICIONES_DE_CONVERSION } from '../services';
import { ORIGEN_FONDOS_LABELS } from '@/lib/constants';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { History } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from '@/components/ui/dialog';
import {
    Table,
    TableHeader,
    TableBody,
    TableHead,
    TableRow,
    TableCell,
} from '@/components/ui/table';
import { Deuda, ReposicionDeuda } from '../types';
import { formatDate } from '@/lib/utils';
import { formatCurrency } from '@/lib/moneda';

export function HistorialDeudaDialog({ deuda, reposiciones }: { deuda: Deuda; reposiciones: ReposicionDeuda[] }) {
    const [open, setOpen] = useState(false);

    const [seleccion, setSeleccion] = useState<ReposicionDeuda | null>(null);
    const [motivo, setMotivo] = useState('');
    const [pendiente, iniciar] = useTransition();
    const router = useRouter();
    const restaurar = Boolean(seleccion?.anuladaAt);

    function confirmar() {
        if (!seleccion) return;
        iniciar(async () => {
            try {
                const resultado = restaurar
                    ? await restaurarReposicion(deuda.id, seleccion.id)
                    : await anularReposicion(deuda.id, seleccion.id, motivo);
                if (!resultado.ok) {
                    toast.error(resultado.error);
                    return;
                }
                toast.success(restaurar ? 'Reposición restaurada' : 'Reposición anulada');
                setSeleccion(null);
                router.refresh();
            } catch (error) {
                console.error(error);
                toast.error('No se pudo actualizar la reposición');
            }
        });
    }


    return (
        <>
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogTrigger
                    render={
                        <Button variant="ghost" size="icon" aria-label="Ver historial de reposiciones">
                            <History className="h-4 w-4" />
                        </Button>
                    }
                />
                <DialogContent className="sm:max-w-4xl max-h-[85vh] overflow-y-auto">
                    <DialogHeader>
                        <DialogTitle>Historial de &quot;{deuda.descripcion}&quot;</DialogTitle>
                    </DialogHeader>
                    {deuda.deudaReemplazoId && (
                        <p className="text-sm text-muted-foreground">
                            Importe original {formatCurrency(deuda.montoTotal, deuda.moneda)}.
                            El saldo se trasladó a la deuda en USD {deuda.deudaReemplazoId}.
                        </p>
                    )}

                    {reposiciones.length === 0 ? (
                        <p className="text-sm text-muted-foreground">Todavía no se registraron reposiciones.</p>
                    ) : (
                        <Table>
                            <TableHeader>
                                <TableRow>
                                    <TableHead>Fecha</TableHead>
                                    <TableHead>Acreditado</TableHead>
                                    <TableHead>Pagado</TableHead>
                                    <TableHead>Cotización</TableHead>
                                    <TableHead>Cuenta</TableHead>
                                    <TableHead>Estado y Notas</TableHead>
                                    <TableHead>Acciones</TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {reposiciones.map((r) => (
                                    <TableRow key={r.id}>
                                        <TableCell>
                                            {deuda.deudaReemplazoId
                                                ? new Intl.DateTimeFormat('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date(r.fecha))
                                                : formatDate(r.fecha)}
                                        </TableCell>
                                        <TableCell>{formatCurrency(r.monto, deuda.moneda)}</TableCell>
                                        <TableCell>{formatCurrency(r.montoPagado, r.monedaPago)}</TableCell>
                                        <TableCell>{r.tipoCambio ? formatCurrency(r.tipoCambio, 'ARS') : '—'}</TableCell>
                                        <TableCell>{ORIGEN_FONDOS_LABELS[r.origenFondos]}{r.origenFondos === 'ARQ' && r.monedaPago === 'USD' ? ' (USDC)' : ''}</TableCell>
                                        <TableCell className="max-w-48 truncate whitespace-normal text-muted-foreground">
                                            {r.anuladaAt && (
                                                <p className="font-medium">
                                                    Anulada {formatDate(r.anuladaAt)}{r.motivoAnulacion ? ` · ${r.motivoAnulacion}` : ''}
                                                </p>
                                            )}
                                            {r.notas ?? (r.anuladaAt ? null : '—')}
                                        </TableCell>

                                        <TableCell>
                                            {!deuda.eliminadaAt && !deuda.deudaReemplazoId
                                                && !REPOSICIONES_DE_CONVERSION.includes(r.id)
                                                && (!r.anuladaAt || r.anulacionReversible) && (
                                                    <Button variant="outline" size="sm" onClick={() => {
                                                        setMotivo('');
                                                        setSeleccion(r);
                                                    }}>
                                                        {r.anuladaAt ? 'Restaurar reposición' : 'Anular reposición'}
                                                    </Button>
                                            )}
                                        </TableCell>
                                    </TableRow>
                                ))}
                            </TableBody>
                        </Table>
                    )}
                </DialogContent>
            </Dialog>

                <Dialog open={Boolean(seleccion)} onOpenChange={(abierto) => {
                    if (!abierto && !pendiente) setSeleccion(null);
                }}>
                    <DialogContent>
                        <DialogHeader>
                            <DialogTitle>{restaurar ? '¿Restaurar esta reposición?' : '¿Anular esta reposición?'}</DialogTitle>
                            <DialogDescription>
                                {seleccion && (restaurar
                                    ? `Se volverán a descontar ${formatCurrency(seleccion.montoPagado, seleccion.monedaPago)} de ${ORIGEN_FONDOS_LABELS[seleccion.origenFondos]} con los datos originales.`
                                    : `Se revertirá el pago de ${formatCurrency(seleccion.montoPagado, seleccion.monedaPago)} imputado a ${ORIGEN_FONDOS_LABELS[seleccion.origenFondos]} y se recalculará lo pendiente de la deuda.`)}
                            </DialogDescription>
                        </DialogHeader>
                        {!restaurar && (
                            <div className="space-y-2">
                                <Label htmlFor="motivoReposicion">Motivo de anulación (opcional)</Label>
                                <Textarea id="motivoReposicion" value={motivo} maxLength={2000}
                                    onChange={(event) => setMotivo(event.target.value)} disabled={pendiente} />
                            </div>
                        )}
                        <DialogFooter>
                            <Button variant="outline" onClick={() => setSeleccion(null)} disabled={pendiente}>Cancelar</Button>
                            <Button variant={restaurar ? 'default' : 'destructive'} onClick={confirmar} disabled={pendiente}>
                                {pendiente ? 'Guardando…' : restaurar ? 'Restaurar reposición' : 'Anular reposición'}
                            </Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
        </>
    );
}
