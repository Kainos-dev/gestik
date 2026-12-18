// src/features/cargos/components/registrar-pago-cargo-button.tsx
'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from '@/components/ui/dialog';
import { PagoForm } from '@/features/pagos/components/pago-form';
import { Cliente } from '@/features/clients/types';

interface RegistrarPagoCargoButtonProps {
    clienteId: string;
    servicioId: string;
    clientes: Cliente[];
    montoProgramado?: number;
}

export function RegistrarPagoCargoButton({
    clienteId,
    servicioId,
    clientes,
    montoProgramado,
}: RegistrarPagoCargoButtonProps) {
    const [open, setOpen] = useState(false);

    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger render={<Button variant="outline" size="sm">Registrar ingreso</Button>} />
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>Registrar Ingreso</DialogTitle>
                </DialogHeader>
                <PagoForm
                    clientes={clientes}
                    clienteIdFijo={clienteId}
                    servicioIdFijo={servicioId}
                    montoProgramado={montoProgramado}
                    onSuccess={() => setOpen(false)}
                />
            </DialogContent>
        </Dialog>
    );
}
