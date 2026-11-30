'use client';

import { useId, useState, useTransition } from 'react';
import { Ban, RotateCcw } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { formatCurrency } from '@/lib/moneda';
import { formatDate } from '@/lib/utils';
import { anularGasto, restaurarGasto } from '../actions';
import type { Gasto } from '../types';

export function EstadoGastoDialog({ gasto, registroAnuladoId }: { gasto: Gasto; registroAnuladoId?: string }) {
    const router = useRouter();
    const motivoId = useId();
    const [open, setOpen] = useState(false);
    const [motivo, setMotivo] = useState('');
    const [pendiente, startTransition] = useTransition();
    const restaurar = Boolean(registroAnuladoId);
    const accion = restaurar ? 'Restaurar gasto' : 'Anular gasto';

    function confirmar() {
        startTransition(async () => {
            try {
                const resultado = registroAnuladoId
                    ? await restaurarGasto(registroAnuladoId)
                    : await anularGasto(gasto.id, motivo);
                if (!resultado.ok) {
                    toast.error(resultado.error);
                    return;
                }
                setOpen(false);
                toast.success(restaurar ? 'Gasto restaurado' : 'Gasto anulado');
                router.refresh();
            } catch (error) {
                toast.error(restaurar ? 'Ocurrió un error al restaurar el gasto' : 'Ocurrió un error al anular el gasto');
                console.error(error);
            }
        });
    }

    return (
        <Dialog open={open} onOpenChange={(abierto) => {
            if (pendiente) return;
            if (abierto) setMotivo('');
            setOpen(abierto);
        }}>
            <DialogTrigger render={
                restaurar
                    ? <Button variant="outline" size="sm"><RotateCcw className="h-4 w-4" /> Restaurar</Button>
                    : <Button variant="ghost" size="icon" aria-label={accion}><Ban className="h-4 w-4 text-destructive" /></Button>
            } />
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{restaurar ? '¿Restaurar este gasto?' : '¿Anular este gasto?'}</DialogTitle>
                    <DialogDescription>
                        {gasto.descripcion} · {formatCurrency(gasto.monto, gasto.moneda)} · {formatDate(gasto.fecha)}
                    </DialogDescription>
                </DialogHeader>
                <p className="text-sm text-muted-foreground">
                    {restaurar
                        ? 'El gasto vuelve a los totales vigentes con su fecha, moneda y origen de fondos originales.'
                        : 'El gasto deja de contar en los totales vigentes y queda guardado en Anulados.'}
                </p>
                {!restaurar && (
                    <div className="space-y-1.5">
                        <Label htmlFor={motivoId}>Motivo *</Label>
                        <Textarea id={motivoId} rows={2} maxLength={500} value={motivo}
                            disabled={pendiente} onChange={(event) => setMotivo(event.target.value)} />
                    </div>
                )}
                <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                    <Button variant="outline" onClick={() => setOpen(false)} disabled={pendiente}>Cancelar</Button>
                    <Button variant={restaurar ? 'default' : 'destructive'} onClick={confirmar}
                        disabled={pendiente || (!restaurar && motivo.trim().length < 3)}>
                        {pendiente ? (restaurar ? 'Restaurando...' : 'Anulando...') : accion}
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );
}
