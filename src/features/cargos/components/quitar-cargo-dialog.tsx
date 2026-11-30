// src/features/cargos/components/quitar-cargo-dialog.tsx
'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { formatCurrency } from '@/lib/moneda';
import { formatDate } from '@/lib/utils';
import { quitarCargo } from '../actions';
import { Cargo } from '../types';

export function QuitarCargoDialog({ cargo }: { cargo: Cargo }) {
    const router = useRouter();
    const [open, setOpen] = useState(false);
    const [motivo, setMotivo] = useState('');
    const [isPending, startTransition] = useTransition();

    function confirmar() {
        startTransition(async () => {
            try {
                const resultado = await quitarCargo(cargo.id, motivo);
                if (!resultado.ok) {
                    toast.error(resultado.error);
                    return;
                }
                toast.success('Cargo quitado');
                setOpen(false);
                router.refresh();
            } catch (error) {
                toast.error('Ocurrió un error al quitar el cargo');
                console.error(error);
            }
        });
    }

    return (
        <Dialog open={open} onOpenChange={(abierto) => { if (abierto) setMotivo(''); setOpen(abierto); }}>
            <DialogTrigger
                render={
                    <Button variant="ghost" size="icon" aria-label="Quitar cargo">
                        <Trash2 className="h-4 w-4 text-destructive" />
                    </Button>
                }
            />
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>¿Quitar este cargo?</DialogTitle>
                    <DialogDescription>
                        {cargo.clienteNombre} · {formatCurrency(cargo.monto, cargo.moneda)} · vence el {formatDate(cargo.vencimiento)}
                    </DialogDescription>
                </DialogHeader>
                <p className="text-sm text-muted-foreground">
                    Deja de contar como deuda del cliente y en Balance Mensual. Los datos del cargo y el motivo quedan
                    guardados en el historial interno.
                </p>
                <div className="space-y-1.5">
                    <Label htmlFor={`motivo-cargo-${cargo.id}`}>Motivo *</Label>
                    <Textarea
                        id={`motivo-cargo-${cargo.id}`}
                        rows={2}
                        maxLength={500}
                        placeholder="Ej: el servicio está desactivado y este período no se presta"
                        value={motivo}
                        onChange={(e) => setMotivo(e.target.value)}
                    />
                </div>
                <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                    <Button variant="outline" onClick={() => setOpen(false)} disabled={isPending}>
                        Cancelar
                    </Button>
                    <Button variant="destructive" onClick={confirmar} disabled={isPending || motivo.trim().length < 3}>
                        {isPending ? 'Quitando...' : 'Quitar cargo'}
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );
}
