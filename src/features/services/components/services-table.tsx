// src/features/servicios/components/servicios-table.tsx
'use client';

import { useState } from 'react';
import { ColumnDef } from '@tanstack/react-table';
import { Servicio } from '../types';
import { calcularEstadoRenovacion } from '../services';
import { RenovarServicioDialog } from './renovar-servicio-dialog';
import { EditarServicioDialog } from './edit-service-dialog';
import { NuevoServicioDialog } from './new-service-dialog';
import { BotoneraVistas } from '@/components/shared/barra-herramientas';
import { DataTable } from '@/components/shared/data-table';
import { BotonVigencia, DetalleVigencia } from '@/features/vigencia/components/vigencia-dialog';
import { vigenciaDeServicio } from './vigencia-servicio';
import { StatusBadge } from '@/components/shared/status-badge';
import { ClienteColorDot } from '@/components/shared/cliente-color-dot';
import { TIPO_SERVICIO_LABELS, FRECUENCIA_LABELS } from '@/lib/constants';
import { formatDate, formatDateLocal } from '@/lib/utils';
import { formatCurrency } from '@/lib/moneda';
import { Cliente } from '@/features/clients/types';

// Los títulos largos van en dos renglones: así entran los botones a 1440 px.
function titulo(texto: string) {
  return function Titulo() {
    return <span className="inline-block w-20 py-1 leading-tight whitespace-normal">{texto}</span>;
  };
}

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
      accessorKey: 'frecuencia',
      header: 'Frecuencia',
      cell: ({ row }) => FRECUENCIA_LABELS[row.original.frecuencia],
    },
    {
      accessorKey: 'proximoCobro',
      header: titulo('Próx. renovación'),
      cell: ({ row }) =>
        // Si se pausó o finalizó a mano, no se genera hasta reactivarlo.
        row.original.estado === 'ACTIVO' && row.original.proximoCobro ? formatDate(row.original.proximoCobro) : '—',
    },
    {
      accessorKey: 'fechaFin',
      header: 'Finaliza',
      cell: ({ row }) => (row.original.fechaFin ? formatDate(row.original.fechaFin) : '—'),
    },
    {
      id: 'estadoPago',
      header: titulo('Estado de pago'),
      cell: ({ row }) => {
        const estadoPago = calcularEstadoRenovacion(row.original.estadoEfectivo, row.original.proximoCobro);
        return estadoPago ? <StatusBadge value={estadoPago} /> : <span className="text-muted-foreground text-sm">—</span>;
      },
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
      accessorKey: 'createdAt',
      header: titulo('Fecha de creación'),
      cell: ({ row }) => formatDateLocal(row.original.createdAt),
    },
    {
      id: 'acciones',
      header: '',
      cell: ({ row }) => (
        <div className="flex items-center justify-end gap-1">
          <EditarServicioDialog servicio={row.original} clientes={clientes} />
          <RenovarServicioDialog servicio={row.original} />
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
