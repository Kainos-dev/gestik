// src/features/gastos/components/gastos-table.tsx
'use client';

import { useState, type ReactNode } from 'react';
import { ColumnDef } from '@tanstack/react-table';
import type { Gasto, GastoAnulado } from '../types';
import { EstadoGastoDialog } from './estado-gasto-dialog';
import { BotoneraVistas } from '@/components/shared/barra-herramientas';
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
            header: 'Gasto Fijo',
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
    const [vista, setVista] = useState<'VIGENTES' | 'ANULADOS'>('VIGENTES');
    const filtros = (
        <BotoneraVistas
            etiqueta="Vista de gastos"
            vistas={[
                { value: 'VIGENTES', label: 'Vigentes', cantidad: gastos.length },
                { value: 'ANULADOS', label: 'Anulados', cantidad: anulados.length },
            ]}
            actual={vista}
            onChange={setVista}
        />
    );

    // La key separa las dos tablas: cada vista arranca con su propia búsqueda.
    return vista === 'VIGENTES' ? (
        <DataTable
            key="vigentes"
            columns={vigentes}
            data={gastos}
            searchPlaceholder="Buscar gasto..."
            filtros={filtros}
            acciones={acciones}
        />
    ) : (
        <DataTable
            key="anulados"
            columns={archivados}
            data={anulados}
            searchPlaceholder="Buscar gasto anulado..."
            filtros={filtros}
        />
    );
}
