// src/features/ingresos-extraordinarios/components/cobros-extraordinarios-table.tsx
'use client';

import { useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { ColumnDef } from '@tanstack/react-table';
import { toast } from 'sonner';
import { RotateCcw } from 'lucide-react';

import { DataTable } from '@/components/shared/data-table';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ORIGEN_FONDOS_LABELS } from '@/lib/constants';
import { formatCurrency } from '@/lib/moneda';
import { formatDate } from '@/lib/utils';
import { CATEGORIA_INGRESO_LABELS } from '../schema';
import { restaurarCobroExtraordinario } from '../actions';
import type { CobroExtraordinarioAnulado } from '../queries';
import type { CobroExtraordinario, IngresoExtraordinario } from '../types';
import { AnularCobroDialog, EditarCobroDialog } from './dialogos';

interface FilaCobro {
    ingreso: IngresoExtraordinario;
    cobro: CobroExtraordinario;
}

const Origen = () => <Badge variant="outline" className="border-dashed text-muted-foreground">Extraordinario</Badge>;

const columnas: ColumnDef<FilaCobro>[] = [
    { id: 'fecha', header: 'Fecha', accessorFn: (f) => f.cobro.fecha, cell: ({ row }) => formatDate(row.original.cobro.fecha) },
    {
        id: 'origen',
        header: 'Origen',
        cell: ({ row }) => (
            <div className="space-y-0.5">
                <Origen />
                <p className="text-xs text-muted-foreground">{CATEGORIA_INGRESO_LABELS[row.original.ingreso.categoria]}</p>
            </div>
        ),
    },
    { id: 'persona', header: 'Persona', accessorFn: (f) => f.ingreso.persona, cell: ({ row }) => row.original.ingreso.persona },
    { id: 'concepto', header: 'Concepto', accessorFn: (f) => f.ingreso.concepto, cell: ({ row }) => <span className="block min-w-24 whitespace-normal">{row.original.ingreso.concepto}</span> },
    { id: 'monto', header: 'Monto', cell: ({ row }) => { const c = row.original.cobro; return <span>{formatCurrency(c.monto, c.moneda)}{c.montoRecibido !== null && c.monedaRecibida && <span className="block text-xs text-muted-foreground">recibido {formatCurrency(c.montoRecibido, c.monedaRecibida)}</span>}</span>; } },
    { id: 'cuenta', header: 'Ingresó En', cell: ({ row }) => ORIGEN_FONDOS_LABELS[row.original.cobro.cuentaDestino] },
    {
        id: 'acciones',
        header: '',
        cell: ({ row }) => (
            <div className="flex justify-end gap-1">
                <EditarCobroDialog ingreso={row.original.ingreso} cobro={row.original.cobro} />
                <AnularCobroDialog ingreso={row.original.ingreso} cobro={row.original.cobro} />
            </div>
        ),
    },
];

export function CobrosExtraordinariosTable({ ingresos }: { ingresos: IngresoExtraordinario[] }) {
    const filas = ingresos
        .filter((i) => i.estado !== 'ANULADO')
        .flatMap((ingreso) => ingreso.cobros.map((cobro) => ({ ingreso, cobro })))
        .sort((a, b) => b.cobro.fecha.localeCompare(a.cobro.fecha) || b.cobro.createdAt.getTime() - a.cobro.createdAt.getTime());
    return <DataTable columns={columnas} data={filas} buscador={false} />;
}

function AccionRestaurar({ anulado }: { anulado: CobroExtraordinarioAnulado }) {
    const router = useRouter();
    const [isPending, startTransition] = useTransition();
    return (
        <Button variant="outline" size="sm" disabled={isPending}
            onClick={() => {
                if (!window.confirm(`¿Restaurar el cobro de ${formatCurrency(anulado.cobro.monto, anulado.cobro.moneda)} de ${anulado.persona} (${formatDate(anulado.cobro.fecha)})?\n\nVuelve a contar en la cuenta, el saldo del ingreso, Balance Mensual y Gestión.`)) return;
                startTransition(async () => {
                    try {
                        const resultado = await restaurarCobroExtraordinario(anulado.registroAnuladoId);
                        if (!resultado.ok) {
                            toast.error(resultado.error);
                            return;
                        }
                        toast.success('Cobro restaurado');
                        router.refresh();
                    } catch (error) {
                        toast.error('Ocurrió un error al restaurar el cobro');
                        console.error(error);
                    }
                });
            }}>
            <RotateCcw className="h-4 w-4" />
            {isPending ? 'Restaurando...' : 'Restaurar'}
        </Button>
    );
}

const columnasAnulados: ColumnDef<CobroExtraordinarioAnulado>[] = [
    { id: 'fecha', header: 'Fecha del Ingreso', cell: ({ row }) => formatDate(row.original.cobro.fecha) },
    { id: 'origen', header: 'Origen', cell: () => <Origen /> },
    { id: 'persona', header: 'Persona', cell: ({ row }) => row.original.persona },
    { id: 'concepto', header: 'Concepto', cell: ({ row }) => row.original.concepto },
    { id: 'monto', header: 'Monto', cell: ({ row }) => formatCurrency(row.original.cobro.monto, row.original.cobro.moneda) },
    { id: 'cuenta', header: 'Ingresó En', cell: ({ row }) => ORIGEN_FONDOS_LABELS[row.original.cobro.cuentaDestino] },
    { id: 'anulado', header: 'Anulado el', cell: ({ row }) => formatDate(row.original.anuladoAt) },
    { id: 'motivo', header: 'Motivo', cell: ({ row }) => <span className="text-muted-foreground">{row.original.motivo}</span> },
    { id: 'acciones', header: '', cell: ({ row }) => <AccionRestaurar anulado={row.original} /> },
];

export function CobrosExtraordinariosAnuladosTable({ anulados }: { anulados: CobroExtraordinarioAnulado[] }) {
    return <DataTable columns={columnasAnulados} data={anulados} buscador={false} />;
}
