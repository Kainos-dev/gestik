'use client';

import { useState } from 'react';
import { ColumnDef } from '@tanstack/react-table';
import { Cargo } from '../types';
import { calcularEstadoCargo, nombreServicio, restanteDeCargo } from '../services';
import type { CobroProgramado } from '@/features/avisos/motor';
import { BotoneraVistas } from '@/components/shared/barra-herramientas';
import { DataTable } from '@/components/shared/data-table';
import { StatusBadge } from '@/components/shared/status-badge';
import { ClienteColorDot } from '@/components/shared/cliente-color-dot';
import { cn, dateToSqlDateString, formatDate } from '@/lib/utils';
import { formatCurrency, type Moneda } from '@/lib/moneda';
import { Cliente } from '@/features/clients/types';
import { DetalleCargoDialog, inicioPeriodo } from './detalle-cargo-dialog';
import { RegistrarPagoCargoButton } from './registrar-pago-cargo-button';
import { QuitarCargoDialog } from './quitar-cargo-dialog';

// Un renglón es un cargo real o un cobro programado, que todavía no tiene cargo
// (el cron lo crea el día que corresponde cobrarlo). Nunca los dos a la vez.
interface Fila {
    clave: string;
    clienteId: string;
    clienteNombre: string;
    clienteColor: string;
    servicioId: string;
    servicioNombre: string;
    moneda: Moneda;
    inicio: string; // "YYYY-MM-DD"
    cobro: string; // "YYYY-MM-DD", día en que corresponde cobrarlo
    monto: number;
    cubierto: number;
    restante: number;
    cargo: Cargo | null; // null = programado
    // Sólo en los programados con saldo: por qué todavía no se puede cobrar desde acá.
    antes: string | null;
}

const filaDeCargo = (cargo: Cargo): Fila => ({
    clave: cargo.id,
    clienteId: cargo.clienteId,
    clienteNombre: cargo.clienteNombre ?? '—',
    clienteColor: cargo.clienteColor ?? '',
    servicioId: cargo.servicioId,
    servicioNombre: nombreServicio(cargo),
    moneda: cargo.moneda,
    inicio: inicioPeriodo(cargo),
    cobro: dateToSqlDateString(new Date(cargo.vencimiento)),
    monto: cargo.monto,
    cubierto: cargo.montoCubierto,
    restante: restanteDeCargo(cargo),
    cargo,
    antes: null,
});

// Un ingreso cubre primero lo más antiguo del servicio: desde un programado sólo
// se cobra si no queda nada anterior, igual que en Avisos.
function filasProgramadas(programados: CobroProgramado[], cargos: Fila[]): Fila[] {
    const conCargoPendiente = new Set(cargos.filter((f) => f.restante > 0).map((f) => f.servicioId));
    const yaHayUnoSinCobrar = new Set<string>();
    return programados.map((p) => {
        let antes: string | null = null;
        if (p.saldo > 0) {
            if (conCargoPendiente.has(p.servicioId)) antes = 'Primero cobrá lo pendiente';
            else if (yaHayUnoSinCobrar.has(p.servicioId)) antes = 'Primero cobrá el anterior';
            yaHayUnoSinCobrar.add(p.servicioId);
        }
        return {
            clave: p.clave,
            clienteId: p.clienteId,
            clienteNombre: p.clienteNombre,
            clienteColor: p.clienteColor,
            servicioId: p.servicioId,
            servicioNombre: p.servicioNombre,
            moneda: p.moneda,
            inicio: p.inicioPeriodo,
            cobro: p.vencimiento,
            monto: p.monto,
            cubierto: Math.round((p.monto - p.saldo) * 100) / 100,
            restante: p.saldo,
            cargo: null,
            antes,
        };
    });
}

function EstadoDeFila({ fila }: { fila: Fila }) {
    if (fila.cargo) {
        return <StatusBadge value={calcularEstadoCargo(fila.monto, fila.cubierto, fila.cargo.vencimiento)} />;
    }
    return (
        <StatusBadge
            value={fila.restante === 0 ? 'ANTICIPADO' : fila.cubierto > 0 ? 'ANTICIPO_PARCIAL' : 'PROGRAMADO'}
        />
    );
}

function columnas(clientes: Cliente[]): ColumnDef<Fila>[] {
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
        { accessorKey: 'servicioNombre', header: 'Servicio' },
        {
            // El del cargo, no el actual del servicio. El vencimiento está en el detalle.
            id: 'inicioPeriodo',
            header: 'Inicio del Período Actual',
            cell: ({ row }) => {
                const { inicio, cobro, cargo } = row.original;
                return (
                    <>
                        {formatDate(inicio)}
                        {(!cargo || cargo.cobraAlFinalizar) && (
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
                const { cargo, restante, antes, clienteId, servicioId } = row.original;
                // Ofrecer el cobro solo en filas con saldo pendiente.
                const debe = restante > 0;
                return (
                    <div className="flex items-center justify-end gap-1">
                        {cargo && <DetalleCargoDialog cargo={cargo} />}
                        {cargo && debe && cargo.sePuedeQuitar && <QuitarCargoDialog cargo={cargo} />}
                        {debe && antes && <span className="text-xs text-muted-foreground">{antes}</span>}
                        {debe && !antes && (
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

type Vista = 'PENDIENTES' | 'PROGRAMADOS' | 'COBRADOS' | 'TODOS';

const VISTAS: { value: Vista; label: string }[] = [
    { value: 'PENDIENTES', label: 'Pendientes' },
    { value: 'PROGRAMADOS', label: 'Programados' },
    { value: 'COBRADOS', label: 'Cobrados' },
    { value: 'TODOS', label: 'Todos' },
];

// "Pendientes" es todo lo que falta cobrar de los cargos ya generados, aunque sea
// una parte. Un programado cobrado entero por adelantado también está en "Cobrados".
function perteneceAVista(fila: Fila, vista: Vista): boolean {
    if (vista === 'TODOS') return true;
    if (vista === 'PROGRAMADOS') return fila.cargo === null;
    if (vista === 'COBRADOS') return fila.restante === 0;
    return fila.cargo !== null && fila.restante > 0;
}

export function CargosTable({
    cargos,
    programados,
    clientes,
}: {
    cargos: Cargo[];
    programados: CobroProgramado[];
    clientes: Cliente[];
}) {
    const [vista, setVista] = useState<Vista>('PENDIENTES');
    const reales = cargos.map(filaDeCargo);
    const filas = [...filasProgramadas(programados, reales), ...reales];
    return (
        <DataTable
            key={vista}
            columns={columnas(clientes)}
            // Los programados, del más próximo al más lejano; el resto, del
            // período más nuevo al más viejo.
            data={filas
                .filter((f) => perteneceAVista(f, vista))
                .sort((a, b) =>
                    vista === 'PROGRAMADOS' ? a.cobro.localeCompare(b.cobro) : b.inicio.localeCompare(a.inicio),
                )}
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
