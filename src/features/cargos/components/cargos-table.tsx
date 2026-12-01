// src/features/cargos/components/cargos-table.tsx
'use client';

import { useState } from 'react';
import { ColumnDef } from '@tanstack/react-table';
import { Cargo } from '../types';
import { calcularEstadoCargo, nombreServicio, restanteDeCargo, totalPendientePorServicio } from '../services';
import { BotoneraVistas } from '@/components/shared/barra-herramientas';
import { DataTable } from '@/components/shared/data-table';
import { StatusBadge } from '@/components/shared/status-badge';
import { ClienteColorDot } from '@/components/shared/cliente-color-dot';
import { cn, formatDate } from '@/lib/utils';
import { formatCurrency } from '@/lib/moneda';
import { Cliente } from '@/features/clients/types';
import { DetalleCargoDialog, inicioPeriodo } from './detalle-cargo-dialog';
import { RegistrarPagoCargoButton } from './registrar-pago-cargo-button';
import { QuitarCargoDialog } from './quitar-cargo-dialog';

function columnas(clientes: Cliente[], pendientesPorServicio: Map<string, number>): ColumnDef<Cargo>[] {
    return [
        {
            accessorKey: 'clienteNombre',
            header: 'Cliente',
            cell: ({ row }) => (
                <div className="flex items-center gap-2">
                    <ClienteColorDot color={row.original.clienteColor} nombre={row.original.clienteNombre} />
                    {row.original.clienteNombre}
                </div>
            ),
        },
        { id: 'servicio', header: 'Servicio', cell: ({ row }) => nombreServicio(row.original) },
        {
            // El del cargo, no el actual del servicio. El vencimiento está en el detalle.
            id: 'inicioPeriodo',
            header: 'Inicio del Período Actual',
            cell: ({ row }) => formatDate(inicioPeriodo(row.original)),
        },
        {
            accessorKey: 'monto',
            header: 'Monto',
            cell: ({ row }) => formatCurrency(row.original.monto, row.original.moneda),
        },
        {
            id: 'cubierto',
            header: 'Cubierto',
            cell: ({ row }) => formatCurrency(row.original.montoCubierto, row.original.moneda),
        },
        {
            id: 'restante',
            header: 'Restante',
            cell: ({ row }) => {
                const restante = restanteDeCargo(row.original);
                return (
                    <span className={cn('tabular-nums', restante > 0 ? 'font-semibold' : 'text-muted-foreground')}>
                        {formatCurrency(restante, row.original.moneda)}
                    </span>
                );
            },
        },
        {
            id: 'estado',
            header: 'Estado',
            cell: ({ row }) => (
                <StatusBadge
                    value={calcularEstadoCargo(row.original.monto, row.original.montoCubierto, row.original.vencimiento)}
                />
            ),
        },
        {
            id: 'acciones',
            header: '',
            cell: ({ row }) => {
                // El botón solo aparece si ESTA fila tiene saldo propio (no
                // tiene sentido invitar a pagar un cargo ya cubierto), pero
                // el monto sugerido sigue siendo el total pendiente del
                // servicio (ver comentario de totalPendientePorServicio).
                const debe = restanteDeCargo(row.original) > 0;
                const pendienteServicio = pendientesPorServicio.get(row.original.servicioId) ?? 0;
                return (
                    <div className="flex items-center justify-end gap-1">
                        <DetalleCargoDialog cargo={row.original} />
                        {debe && row.original.sePuedeQuitar && <QuitarCargoDialog cargo={row.original} />}
                        {debe && (
                            <RegistrarPagoCargoButton
                                clienteId={row.original.clienteId}
                                servicioId={row.original.servicioId}
                                montoSugerido={pendienteServicio}
                                clientes={clientes}
                            />
                        )}
                    </div>
                );
            },
        },
    ];
}

type Vista = 'PENDIENTES' | 'COBRADOS' | 'TODOS';

const VISTAS: { value: Vista; label: string }[] = [
    { value: 'PENDIENTES', label: 'Pendientes' },
    { value: 'COBRADOS', label: 'Cobrados' },
    { value: 'TODOS', label: 'Todos' },
];

// "Pendientes" es todo lo que falta cobrar, aunque sea una parte: pendientes,
// parciales y vencidos.
function perteneceAVista(cargo: Cargo, vista: Vista): boolean {
    if (vista === 'TODOS') return true;
    const cobrado = calcularEstadoCargo(cargo.monto, cargo.montoCubierto, cargo.vencimiento) === 'PAGADO';
    return cobrado === (vista === 'COBRADOS');
}

export function CargosTable({ cargos, clientes }: { cargos: Cargo[]; clientes: Cliente[] }) {
    const [vista, setVista] = useState<Vista>('PENDIENTES');
    // Sobre todos los cargos, no sólo los de la vista elegida.
    const pendientesPorServicio = totalPendientePorServicio(cargos);
    return (
        <DataTable
            columns={columnas(clientes, pendientesPorServicio)}
            // Del período más nuevo al más viejo, según la fecha que se muestra.
            data={cargos
                .filter((c) => perteneceAVista(c, vista))
                .sort((a, b) => inicioPeriodo(b).localeCompare(inicioPeriodo(a)))}
            searchPlaceholder="Buscar Cargo"
            filtros={
                <BotoneraVistas
                    etiqueta="Vista de cargos"
                    vistas={VISTAS.map((v) => ({ ...v, cantidad: cargos.filter((c) => perteneceAVista(c, v.value)).length }))}
                    actual={vista}
                    onChange={setVista}
                />
            }
        />
    );
}
