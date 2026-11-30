// src/features/gastos/components/gastos-table.tsx
'use client';

import { ColumnDef } from '@tanstack/react-table';
import type { Gasto, GastoAnulado } from '../types';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { EstadoGastoDialog } from './estado-gasto-dialog';
import type { ReactNode } from 'react';
import { DataTable } from '@/components/shared/data-table';
import { EditarGastoDialog } from './edit-gasto-dialog';
import { CATEGORIA_GASTO_LABELS, ORIGEN_FONDOS_LABELS } from '@/lib/constants';
import { formatDate } from '@/lib/utils';
import { MontoConMoneda } from '@/components/shared/monto-con-moneda';

function columnasGasto<T extends Gasto>(): ColumnDef<T>[] {
    return [
        { accessorKey: 'fecha', header: 'Fecha', cell: ({ row }) => formatDate(row.original.fecha) },
        { accessorKey: 'descripcion', header: 'Descripción' },
        {
            accessorKey: 'categoria',
            header: 'Categoría',
            cell: ({ row }) => CATEGORIA_GASTO_LABELS[row.original.categoria],
        },
        {
            accessorKey: 'monto',
            header: 'Monto',
            cell: ({ row }) => <MontoConMoneda monto={row.original.monto} moneda={row.original.moneda} />,
        },
        {
            accessorKey: 'origenFondos',
            header: 'Pagado con',
            cell: ({ row }) => (row.original.origenFondos ? ORIGEN_FONDOS_LABELS[row.original.origenFondos] : '—'),
        },
        {
            accessorKey: 'gastoFijoNombre',
            header: 'Gasto fijo',
            cell: ({ row }) => row.original.gastoFijoNombre ?? '—',
        },
    ];
}

const vigentes: ColumnDef<Gasto>[] = [
    ...columnasGasto<Gasto>(),
    {
        id: 'acciones',
        header: '',
        cell: ({ row }) => (
            <div className="flex">
                <EditarGastoDialog gasto={row.original} />
                <EstadoGastoDialog gasto={row.original} />
            </div>
        ),
    },
];

const archivados: ColumnDef<GastoAnulado>[] = [
    ...columnasGasto<GastoAnulado>(),
    { accessorKey: 'anuladoAt', header: 'Anulado el', cell: ({ row }) => formatDate(row.original.anuladoAt) },
    { accessorKey: 'motivo', header: 'Motivo', cell: ({ row }) => <span className="whitespace-normal break-words">{row.original.motivo}</span> },
    {
        id: 'acciones',
        header: '',
        cell: ({ row }) => <EstadoGastoDialog gasto={row.original} registroAnuladoId={row.original.registroAnuladoId} />,
    },
];

export function GastosTable({ gastos, anulados, acciones }: {
    gastos: Gasto[];
    anulados: GastoAnulado[];
    acciones?: ReactNode;
}) {
    return (
        <Tabs defaultValue="vigentes" className="gap-4">
            <TabsList>
                <TabsTrigger value="vigentes">Vigentes</TabsTrigger>
                <TabsTrigger value="anulados">Anulados</TabsTrigger>
            </TabsList>
            <TabsContent value="vigentes">
                <DataTable columns={vigentes} data={gastos} searchPlaceholder="Buscar gasto..." acciones={acciones} />
            </TabsContent>
            <TabsContent value="anulados">
                <DataTable columns={archivados} data={anulados} searchPlaceholder="Buscar gasto anulado..." />
            </TabsContent>
        </Tabs>
    );
}
