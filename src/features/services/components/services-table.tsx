// src/features/servicios/components/servicios-table.tsx
'use client';

import { useState } from 'react';
import { ColumnDef } from '@tanstack/react-table';
import { Servicio } from '../types';
import { EditarServicioDialog } from './edit-service-dialog';
import { NuevoServicioDialog } from './new-service-dialog';
import { BotoneraVistas } from '@/components/shared/barra-herramientas';
import { DataTable } from '@/components/shared/data-table';
import { BotonVigencia, DetalleVigencia } from '@/features/vigencia/components/vigencia-dialog';
import { vigenciaDeServicio } from './vigencia-servicio';
import { StatusBadge } from '@/components/shared/status-badge';
import { ClienteColorDot } from '@/components/shared/cliente-color-dot';
import { TIPO_SERVICIO_LABELS } from '@/lib/constants';
import { formatDate } from '@/lib/utils';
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
      cell: ({ getValue }) => <span className="inline-block max-w-28 whitespace-normal">{getValue<string>()}</span>,
    },
    {
      accessorKey: 'precio',
      header: 'Precio',
      cell: ({ row }) => formatCurrency(row.original.precio, row.original.moneda),
    },
    {
      accessorKey: 'estadoEfectivo',
      header: 'Estado',
      cell: ({ row }) => (
        <div className="space-y-1">
          <StatusBadge value={row.original.estadoEfectivo} />
          <DetalleVigencia {...row.original} />
        </div>
      ),
    },
    {
      accessorKey: 'inicioPeriodoActual',
      header: 'Inicio del Período Actual',
      cell: ({ row }) => (row.original.inicioPeriodoActual ? formatDate(row.original.inicioPeriodoActual) : '—'),
    },
    {
      accessorKey: 'estadoPago',
      header: 'Estado de Pago',
      cell: ({ row }) => <StatusBadge value={row.original.estadoPago} />,
    },
    {
      id: 'acciones',
      header: () => <div className="text-right">Acciones</div>,
      cell: ({ row }) => (
        <div className="flex items-center justify-end gap-1">
          <EditarServicioDialog servicio={row.original} clientes={clientes} />
          <BotonVigencia datos={vigenciaDeServicio(row.original)} />
        </div>
      ),
    },
  ];
}

type Vista = 'ACTIVOS' | 'DESACTIVADOS' | 'TODOS';

const VISTAS: { value: Vista; label: string }[] = [
  { value: 'ACTIVOS', label: 'Activos' },
  { value: 'DESACTIVADOS', label: 'Desactivados' },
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
      filtros={
        <BotoneraVistas
          etiqueta="Vista de servicios"
          vistas={VISTAS.map((v) => ({ ...v, cantidad: servicios.filter((s) => perteneceAVista(s, v.value)).length }))}
          actual={vista}
          onChange={setVista}
        />
      }
      acciones={<NuevoServicioDialog clientes={clientes} />}
    />
  );
}
