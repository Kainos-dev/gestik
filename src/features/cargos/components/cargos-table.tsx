'use client';

import { useState } from 'react';
import { ColumnDef } from '@tanstack/react-table';
import { Cargo } from '../types';
import { calcularEstadoCargo } from '../services';
import { filasDeCobros, filasDeIngresosExtraordinarios, ordenarCobros, type FilaDeCobro } from '../filas';
import type { IngresoExtraordinario } from '@/features/ingresos-extraordinarios/types';
import { RegistrarCobroDialog } from '@/features/ingresos-extraordinarios/components/dialogos';
import { Badge } from '@/components/ui/badge';
import { hoyEnArgentina } from '@/features/services/calendario';
import type { CobroProgramado } from '@/features/avisos/motor';
import { BotoneraVistas } from '@/components/shared/barra-herramientas';
import { DataTable } from '@/components/shared/data-table';
import { StatusBadge } from '@/components/shared/status-badge';
import { ClienteColorDot } from '@/components/shared/cliente-color-dot';
import { cn, formatDate } from '@/lib/utils';
import { formatCurrency, type Moneda } from '@/lib/moneda';
import { Cliente } from '@/features/clients/types';
import { DetalleCargoDialog } from './detalle-cargo-dialog';
import { RegistrarPagoCargoButton } from './registrar-pago-cargo-button';
import { QuitarCargoDialog } from './quitar-cargo-dialog';
import { HistorialIngresoDialog } from '@/features/ingresos-extraordinarios/components/dialogos';
import { Button } from '@/components/ui/button';

function EstadoDeFila({ fila }: { fila: FilaDeCobro }) {
    const extra = fila.extraordinario;
    if (extra) {
        const hoy = hoyEnArgentina();
        if (fila.restante === 0) return <StatusBadge value={!extra.sinVencimiento && fila.cobro > hoy ? 'ANTICIPADO' : 'PAGADO'} />;
        if (extra.sinVencimiento) return <StatusBadge value={fila.cubierto > 0 ? 'PARCIAL' : 'PENDIENTE'} />;
        if (fila.cobro < hoy) return <StatusBadge value="VENCIDO" />;
        return <StatusBadge value={fila.cubierto > 0 ? 'PARCIAL' : 'PENDIENTE'} />;
    }
    if (fila.cargo) {
        return <StatusBadge value={calcularEstadoCargo(fila.monto, fila.cubierto, fila.cargo.vencimiento)} />;
    }
    return (
        <StatusBadge
            value={fila.restante === 0 ? 'ANTICIPADO' : fila.cubierto > 0 ? 'ANTICIPO_PARCIAL' : 'PROGRAMADO'}
        />
    );
}

function columnas(clientes: Cliente[]): ColumnDef<FilaDeCobro>[] {
    return [
        {
            accessorKey: 'clienteNombre',
            header: 'Cliente',
            cell: ({ row }) => (
                <div className="flex items-center gap-2">
                    {row.original.extraordinario ? (
                        <Badge variant="outline" className="border-dashed px-1.5 text-[10px] font-normal text-muted-foreground" title="Ingreso extraordinario">Extra</Badge>
                    ) : (
                        <ClienteColorDot color={row.original.clienteColor} nombre={row.original.clienteNombre} />
                    )}
                    {row.original.clienteNombre}
                </div>
            ),
        },
        {
            accessorKey: 'servicioNombre',
            header: 'Servicio',
            cell: ({ row }) => (
                <span className="block min-w-24 whitespace-normal">
                    {row.original.servicioNombre}
                    {row.original.extraordinario?.cuota && (
                        <span className="block text-xs text-muted-foreground">
                            Cuota {row.original.extraordinario.cuota.numero} de {row.original.extraordinario.cuota.total}
                        </span>
                    )}
                </span>
            ),
        },
        {
            // El del cargo, no el actual del servicio. El vencimiento está en el detalle.
            id: 'inicioPeriodo',
            // En dos renglones para que la tabla entre sin desplazarse de costado.
            header: () => <span className="block w-28 whitespace-normal">Inicio del Período Actual</span>,
            cell: ({ row }) => {
                const { inicio, cobro, cargo, extraordinario } = row.original;
                if (extraordinario) {
                    return extraordinario.sinVencimiento ? (
                        <StatusBadge value="SIN_VENCIMIENTO" />
                    ) : (
                        <span className="text-muted-foreground">Vence el {formatDate(cobro)}</span>
                    );
                }
                return (
                    <>
                        {formatDate(inicio)}
                        {cobro !== inicio && (!cargo || cargo.cobraAlFinalizar) && (
                            <p className="text-xs text-muted-foreground">Se cobra el {formatDate(cobro)}</p>
                        )}
                    </>
                );
            },
        },
        {
            accessorKey: 'monto',
            header: 'Monto',
            cell: ({ row }) => formatCurrency(row.original.monto, row.original.moneda),
        },
        {
            id: 'cubierto',
            header: 'Cubierto',
            cell: ({ row }) => formatCurrency(row.original.cubierto, row.original.moneda),
        },
        {
            id: 'restante',
            header: 'Restante',
            cell: ({ row }) => (
                <span
                    className={cn(
                        'tabular-nums',
                        row.original.restante > 0 ? 'font-semibold' : 'text-muted-foreground',
                    )}
                >
                    {formatCurrency(row.original.restante, row.original.moneda)}
                </span>
            ),
        },
        { id: 'estado', header: 'Estado', cell: ({ row }) => <EstadoDeFila fila={row.original} /> },
        {
            id: 'acciones',
            header: '',
            cell: ({ row }) => {
                const { cargo, restante, antes, clienteId, servicioId, extraordinario } = row.original;
                // Ofrecer el cobro solo en filas con saldo pendiente.
                const debe = restante > 0;
                return (
                    <div className="flex items-center justify-end gap-1">
                        {extraordinario && <HistorialIngresoDialog ingreso={extraordinario.ingreso} />}
                        {cargo && <DetalleCargoDialog cargo={cargo} />}
                        {cargo && debe && cargo.sePuedeQuitar && <QuitarCargoDialog cargo={cargo} />}
                        {debe && antes && (
                            <span className="inline-block w-24 text-right text-xs leading-tight whitespace-normal text-muted-foreground">
                                {antes}
                            </span>
                        )}
                        {debe && !antes && extraordinario && <RegistrarCobroDialog ingreso={extraordinario.ingreso} trigger={<Button variant="outline" size="sm">Registrar ingreso</Button>} />}
                        {debe && !antes && !extraordinario && (
                            <RegistrarPagoCargoButton
                                clienteId={clienteId}
                                servicioId={servicioId}
                                clientes={clientes}
                                montoProgramado={cargo ? undefined : restante}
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

// "Pendientes" es todo lo que falta cobrar, aunque sea una parte: cargos y el
// próximo cobro de cada servicio. "Cobrados", lo cubierto por completo.
function perteneceAVista(fila: FilaDeCobro, vista: Vista): boolean {
    if (vista === 'TODOS') return true;
    return vista === 'COBRADOS' ? fila.restante === 0 : fila.restante > 0;
}

export function CargosTable({
    cargos,
    programados,
    clientes,
    extraordinarios = [],
}: {
    cargos: Cargo[];
    programados: CobroProgramado[];
    clientes: Cliente[];
    extraordinarios?: IngresoExtraordinario[];
}) {
    const [vista, setVista] = useState<Vista>('PENDIENTES');
    const filas = [...filasDeCobros(cargos, programados), ...filasDeIngresosExtraordinarios(extraordinarios, hoyEnArgentina())];
    return (
        <DataTable
            key={vista}
            columns={columnas(clientes)}
            data={ordenarCobros(filas.filter((f) => perteneceAVista(f, vista)))}
            searchPlaceholder="Buscar Cargo"
            filtros={
                <BotoneraVistas
                    etiqueta="Vista de cargos"
                    // Sobre todas las filas, no sólo las de la vista elegida.
                    vistas={VISTAS.map((v) => ({ ...v, cantidad: filas.filter((f) => perteneceAVista(f, v.value)).length }))}
                    actual={vista}
                    onChange={setVista}
                />
            }
        />
    );
}
