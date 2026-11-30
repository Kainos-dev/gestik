// src/features/servicios/components/servicios-table.tsx
'use client';

import { useState } from 'react';
import { ColumnDef } from '@tanstack/react-table';
import { Servicio } from '../types';
import { calcularEstadoRenovacion } from '../services';
import { RenovarServicioDialog } from './renovar-servicio-dialog';
import { EditarServicioDialog } from './edit-service-dialog';
import { NuevoServicioDialog } from './new-service-dialog';
import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/shared/data-table';
import { StatusBadge } from '@/components/shared/status-badge';
import { ClienteColorDot } from '@/components/shared/cliente-color-dot';
import { TIPO_SERVICIO_LABELS, FRECUENCIA_LABELS } from '@/lib/constants';
import { formatDate, formatDateLocal } from '@/lib/utils';
import { formatCurrency } from '@/lib/moneda';
import { Cliente } from '@/features/clients/types';

function construirColumnas(clientes: Cliente[]): ColumnDef<Servicio>[] {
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
    {
      // El valor es la etiqueta (no el enum) para que el buscador encuentre "Diseño".
      id: 'tipo',
      accessorFn: (servicio) =>
        servicio.tipo === 'OTRO'
          ? servicio.nombrePersonalizado ?? 'Otro'
          : TIPO_SERVICIO_LABELS[servicio.tipo],
      header: 'Servicio',
    },
    {
      accessorKey: 'precio',
      header: 'Precio',
      cell: ({ row }) => formatCurrency(row.original.precio, row.original.moneda),
    },
    {
      accessorKey: 'frecuencia',
      header: 'Frecuencia',
      cell: ({ row }) => FRECUENCIA_LABELS[row.original.frecuencia],
    },
    {
      accessorKey: 'proximoCobro',
      header: 'Próx. renovación',
      cell: ({ row }) =>
        row.original.proximoCobro ? formatDate(row.original.proximoCobro) : '—',
    },
    {
      accessorKey: 'fechaFin',
      header: 'Finaliza',
      cell: ({ row }) => (row.original.fechaFin ? formatDate(row.original.fechaFin) : '—'),
    },
    {
      id: 'estadoPago',
      header: 'Estado de pago',
      cell: ({ row }) => {
        const estadoPago = calcularEstadoRenovacion(row.original.estadoEfectivo, row.original.proximoCobro);
        return estadoPago ? <StatusBadge value={estadoPago} /> : <span className="text-muted-foreground text-sm">—</span>;
      },
    },
    {
      accessorKey: 'estadoEfectivo',
      header: 'Estado',
      cell: ({ row }) => <StatusBadge value={row.original.estadoEfectivo} />,
    },
    {
      accessorKey: 'createdAt',
      header: 'Fecha de creación',
      cell: ({ row }) => formatDateLocal(row.original.createdAt),
    },
    {
      id: 'acciones',
      header: '',
      cell: ({ row }) => (
        <div className="flex items-center justify-end gap-1">
          <EditarServicioDialog servicio={row.original} clientes={clientes} />
          <RenovarServicioDialog servicio={row.original} />
        </div>
      ),
    },
  ];
}

type Vista = 'ACTIVOS' | 'PAUSADOS' | 'TODOS';

const VISTAS: { value: Vista; label: string }[] = [
  { value: 'ACTIVOS', label: 'Activos' },
  { value: 'PAUSADOS', label: 'Pausados' },
  { value: 'TODOS', label: 'Todos' },
];

// Los finalizados (a mano o porque pasó su fecha) sólo aparecen en "Todos".
function perteneceAVista(servicio: Servicio, vista: Vista): boolean {
  if (vista === 'TODOS') return true;
  return servicio.estadoEfectivo === (vista === 'ACTIVOS' ? 'ACTIVO' : 'PAUSADO');
}

export function ServiciosTable({ servicios, clientes }: { servicios: Servicio[]; clientes: Cliente[] }) {
  const [vista, setVista] = useState<Vista>('ACTIVOS');

  return (
    <DataTable
      columns={construirColumnas(clientes)}
      data={servicios.filter((s) => perteneceAVista(s, vista))}
      searchPlaceholder="Buscar Servicio o Cliente"
      buscadorAncho
      filtros={
        <div role="group" aria-label="Vista de servicios" className="inline-flex w-full rounded-md border p-0.5 sm:w-auto">
          {VISTAS.map((v) => (
            <Button
              key={v.value}
              type="button"
              size="sm"
              variant={vista === v.value ? 'default' : 'ghost'}
              aria-pressed={vista === v.value}
              className="flex-1 sm:flex-none"
              onClick={() => setVista(v.value)}
            >
              {v.label}
              <span className="text-xs opacity-70">
                {servicios.filter((s) => perteneceAVista(s, v.value)).length}
              </span>
            </Button>
          ))}
        </div>
      }
      acciones={<NuevoServicioDialog clientes={clientes} />}
    />
  );
}
