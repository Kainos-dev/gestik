// src/features/clients/components/clients-table.tsx
'use client';

import { ColumnDef } from '@tanstack/react-table';
import { Cliente } from '../types';
import { DataTable } from '@/components/shared/data-table';
import { StatusBadge } from '@/components/shared/status-badge';
import { ClienteColorDot } from '@/components/shared/cliente-color-dot';
import { EditarClienteDialog } from './editar-cliente-dialog';
import { formatDate } from '@/lib/utils';
import { NuevoClienteDialog } from './new-client-dialog';
import { EliminarClienteDialog, RestaurarClienteButton } from './eliminar-cliente-dialog';
import type { ClienteEliminado } from '../queries';

const columns: ColumnDef<Cliente>[] = [
    {
        accessorKey: 'nombre',
        header: 'Nombre',
        cell: ({ row }) => (
            <div className="flex items-center gap-2">
                <ClienteColorDot color={row.original.color} nombre={row.original.nombre} />
                {row.original.nombre}
            </div>
        ),
    },
    { accessorKey: 'empresa', header: 'Empresa' },
    {
        accessorKey: 'whatsapp',
        header: 'Celular',
        cell: ({ row }) => row.original.whatsapp ?? '—',
    },
    {
        accessorKey: 'estado',
        header: 'Estado',
        cell: ({ row }) => <StatusBadge value={row.original.estado} />,
    },
    {
        accessorKey: 'fechaAlta',
        header: 'Alta',
        cell: ({ row }) => formatDate(row.original.fechaAlta),
    },
    {
        id: 'acciones',
        header: '',
        cell: ({ row }) => (
            <div className="flex items-center">
                <EditarClienteDialog cliente={row.original} />
                <EliminarClienteDialog cliente={row.original} />
            </div>
        ),
    },
];

export function ClientesTable({ clientes, eliminados = [] }: { clientes: Cliente[]; eliminados?: ClienteEliminado[] }) {
    return (
        <div className="space-y-6">
            <DataTable
                columns={columns}
                data={clientes}
                searchPlaceholder="Buscar Cliente"
                acciones={<NuevoClienteDialog />}
            />
            {eliminados.length > 0 && (
                <section className="space-y-2">
                    <h2 className="text-sm font-medium">Clientes Eliminados</h2>
                    <p className="text-xs text-muted-foreground">
                        No cuentan en ninguna pantalla. Al restaurar vuelven con sus servicios, cargos e ingresos tal como estaban.
                    </p>
                    <ul className="divide-y rounded-md border">
                        {eliminados.map((e) => (
                            <li key={e.id} className="flex items-center justify-between gap-2 p-3 text-sm">
                                <div className="min-w-0">
                                    <p className="flex items-center gap-2 font-medium">
                                        <ClienteColorDot color={e.color} nombre={e.nombre} />
                                        {e.nombre}
                                    </p>
                                    <p className="text-xs text-muted-foreground">
                                        Eliminado el {formatDate(e.eliminadoAt)} · {e.resumen.servicios.length} servicios · {e.resumen.cobros.cantidad} ingresos
                                        {e.motivo ? ` · ${e.motivo}` : ''}
                                    </p>
                                </div>
                                <RestaurarClienteButton clienteId={e.clienteId} />
                            </li>
                        ))}
                    </ul>
                </section>
            )}
        </div>
    );
}