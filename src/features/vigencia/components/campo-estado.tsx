// src/features/vigencia/components/campo-estado.tsx
'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { hoyEnArgentina } from '@/features/services/calendario';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ESTADO_STYLES } from '@/lib/constants';
import type { EstadoVigencia } from '../periodos';
import { VigenciaDialog, type DatosVigencia } from './vigencia-dialog';

const ESTADOS: EstadoVigencia[] = ['ACTIVO', 'PAUSADO', 'FINALIZADO'];

/**
 * Campo Estado de los formularios. "Finalizado" se guarda con el resto del
 * formulario. Desactivar y reactivar llevan fecha, así que elegirlos abre su
 * diálogo y se guardan aparte. Al crear no hay datos: siempre empieza activo.
 */
export function CampoEstado({
    datos,
    finalizar,
    onFinalizar,
    hayCambios,
}: {
    datos?: DatosVigencia;
    finalizar: boolean;
    onFinalizar: (finalizar: boolean) => void;
    hayCambios: boolean; // con cambios sin guardar no se abre: se podrían perder
}) {
    const [open, setOpen] = useState(false);
    const actual = datos?.estadoEfectivo ?? 'ACTIVO';
    const terminoPorFecha = Boolean(datos?.fechaFin && datos.fechaFin < hoyEnArgentina());
    const opciones = ESTADOS.filter((estado) => {
        if (estado === actual) return true;
        if (datos?.bloqueo && estado === 'FINALIZADO') return false;
        return !terminoPorFecha && !(actual === 'FINALIZADO' && estado === 'PAUSADO');
    });

    function elegir(estado: EstadoVigencia | null) {
        if (!estado) return;
        if (estado === actual) onFinalizar(false);
        else if (estado === 'FINALIZADO') onFinalizar(true);
        else if (hayCambios) toast.error('Guardá los cambios antes de desactivar o reactivar.');
        else setOpen(true);
    }

    return (
        <div className="space-y-1.5">
            <Label htmlFor="estado">Estado</Label>
            <Select value={finalizar ? 'FINALIZADO' : actual} onValueChange={elegir} disabled={!datos || opciones.length === 1}>
                <SelectTrigger id="estado" className="w-full">
                    <SelectValue>{(value: string) => ESTADO_STYLES[value]?.label ?? value}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                    {opciones.map((estado) => (
                        <SelectItem key={estado} value={estado}>
                            {ESTADO_STYLES[estado].label}
                        </SelectItem>
                    ))}
                </SelectContent>
            </Select>
            {datos && <VigenciaDialog datos={datos} open={open} onOpenChange={setOpen} />}
        </div>
    );
}
