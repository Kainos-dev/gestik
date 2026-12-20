// src/features/ingresos-extraordinarios/components/ingresos-extraordinarios-panel.tsx
'use client';

import { ConvertirServicioDialog, type ServicioConvertible } from './convertir-servicio-dialog';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { ColumnDef } from '@tanstack/react-table';
import { toast } from 'sonner';
import { RotateCcw } from 'lucide-react';

import { BotoneraVistas } from '@/components/shared/barra-herramientas';
import { DataTable } from '@/components/shared/data-table';
import { StatusBadge } from '@/components/shared/status-badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { MONEDAS, formatCurrency, type Moneda } from '@/lib/moneda';
import { cn, formatDate } from '@/lib/utils';
import { CATEGORIA_INGRESO_LABELS, MODALIDAD_INGRESO_LABELS } from '../schema';
import { restaurarIngresoExtraordinario } from '../actions';
import type { IngresoExtraordinario } from '../types';
import {
    AnularIngresoDialog,
    EditarIngresoDialog,
    HistorialIngresoDialog,
    NuevoIngresoDialog,
    RegistrarCobroDialog,
    estadoParaBadge,
} from './dialogos';

type Vista = 'PENDIENTES' | 'SALDADOS' | 'TODOS' | 'ANULADOS';

function perteneceAVista(i: IngresoExtraordinario, vista: Vista): boolean {
    if (vista === 'ANULADOS') return i.estado === 'ANULADO';
    if (i.estado === 'ANULADO') return false;
    if (vista === 'TODOS') return true;
    return vista === 'SALDADOS' ? i.restante === 0 : i.restante > 0;
}

function Restaurar({ ingreso }: { ingreso: IngresoExtraordinario }) {
    const router = useRouter();
    const [isPending, startTransition] = useTransition();
    return (
        <Button variant="outline" size="sm" disabled={isPending}
            onClick={() => {
                if (!window.confirm(`¿Restaurar el ingreso extraordinario de ${ingreso.persona} (${ingreso.concepto})? Vuelve a contar en Cargos, Balance Mensual y Avisos.`)) return;
                startTransition(async () => {
                    try {
                        const resultado = await restaurarIngresoExtraordinario(ingreso.id);
                        if (!resultado.ok) {
                            toast.error(resultado.error);
                            return;
                        }
                        toast.success('Ingreso extraordinario restaurado');
                        router.refresh();
                    } catch (error) {
                        toast.error('Ocurrió un error al restaurar');
                        console.error(error);
                    }
                });
            }}>
            <RotateCcw className="h-4 w-4" />
            {isPending ? 'Restaurando...' : 'Restaurar'}
        </Button>
    );
}

const columnas: ColumnDef<IngresoExtraordinario>[] = [
    { accessorKey: 'persona', header: 'Persona', cell: ({ row }) => <span className="block min-w-24 whitespace-normal font-medium">{row.original.persona}</span> },
    { accessorKey: 'concepto', header: 'Concepto', cell: ({ row }) => <span className="block min-w-28 whitespace-normal">{row.original.concepto}</span> },
    { id: 'categoria', header: 'Categoría', accessorFn: (i) => CATEGORIA_INGRESO_LABELS[i.categoria], cell: ({ row }) => <span className="block min-w-20 whitespace-normal">{CATEGORIA_INGRESO_LABELS[row.original.categoria]}</span> },
    { id: 'modalidad', header: 'Modalidad', accessorFn: (i) => MODALIDAD_INGRESO_LABELS[i.modalidad], cell: ({ row }) => MODALIDAD_INGRESO_LABELS[row.original.modalidad] },
    { id: 'total', header: 'Monto Total', cell: ({ row }) => formatCurrency(row.original.montoTotal, row.original.moneda) },
    { id: 'cobrado', header: 'Cobrado', cell: ({ row }) => formatCurrency(row.original.cobrado, row.original.moneda) },
    {
        id: 'restante',
        header: 'Restante',
        cell: ({ row }) => (
            <span className={cn('tabular-nums', row.original.restante > 0 ? 'font-semibold' : 'text-muted-foreground')}>
                {formatCurrency(row.original.restante, row.original.moneda)}
            </span>
        ),
    },
    {
        id: 'vencimiento',
        header: 'Próximo Vencimiento',
        cell: ({ row }) => {
            const i = row.original;
            if (i.estado === 'ANULADO' || i.restante === 0) return <span className="text-muted-foreground">—</span>;
            if (i.modalidad === 'SIN_VENCIMIENTO') return <StatusBadge value="SIN_VENCIMIENTO" />;
            return <span className={cn(i.estado === 'VENCIDO' && 'font-medium text-red-600')}>{i.proximoVencimiento ? formatDate(i.proximoVencimiento) : '—'}</span>;
        },
    },
    {
        id: 'progreso',
        header: 'Progreso',
        cell: ({ row }) => {
            const i = row.original;
            if (i.modalidad !== 'CUOTAS') {
                return <span className="text-muted-foreground">{i.montoTotal > 0 ? `${Math.round((i.cobrado / i.montoTotal) * 100)}% cobrado` : '—'}</span>;
            }
            return (
                <div className="min-w-32 space-y-1">
                    <p className="text-xs">{i.cuotasCobradas} de {i.cuotasTotales} cuotas cobradas</p>
                    <Progress value={(i.cuotasCobradas / i.cuotasTotales) * 100} className="h-1.5" />
                </div>
            );
        },
    },
    { id: 'estado', header: 'Estado', cell: ({ row }) => <StatusBadge value={estadoParaBadge(row.original.estado)} /> },
    {
        id: 'acciones',
        header: '',
        cell: ({ row }) => {
            const i = row.original;
            if (i.estado === 'ANULADO') {
                return <div className="flex items-center justify-end gap-1"><HistorialIngresoDialog ingreso={i} /><Restaurar ingreso={i} /></div>;
            }
            return (
                <div className="flex items-center justify-end gap-1">
                    {i.restante > 0 && <RegistrarCobroDialog ingreso={i} />}
                    <HistorialIngresoDialog ingreso={i} />
                    <EditarIngresoDialog ingreso={i} />
                    <AnularIngresoDialog ingreso={i} />
                </div>
            );
        },
    },
];

/** Cuánto falta cobrar por moneda, sin mezclar pesos con dólares. */
function ResumenPendiente({ ingresos }: { ingresos: IngresoExtraordinario[] }) {
    const vigentes = ingresos.filter((i) => i.estado !== 'ANULADO' && i.restante > 0);
    return (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {MONEDAS.map((moneda: Moneda) => {
                const deMoneda = vigentes.filter((i) => i.moneda === moneda);
                const total = deMoneda.reduce((s, i) => s + i.restante, 0);
                const sinVencimiento = deMoneda.filter((i) => i.modalidad === 'SIN_VENCIMIENTO').reduce((s, i) => s + i.restante, 0);
                const vencido = deMoneda.filter((i) => i.estado === 'VENCIDO');
                return (
                    <Card key={moneda} size="sm">
                        <CardHeader>
                            <CardTitle className="text-sm font-medium text-muted-foreground">Pendiente de Cobro en {moneda === 'ARS' ? 'Pesos' : 'Dólares'}</CardTitle>
                        </CardHeader>
                        <CardContent>
                            <p className="text-2xl font-semibold tabular-nums">{formatCurrency(total, moneda)}</p>
                            <p className="text-xs text-muted-foreground">
                                {deMoneda.length} {deMoneda.length === 1 ? 'ingreso' : 'ingresos'}
                                {sinVencimiento > 0 && ` · ${formatCurrency(sinVencimiento, moneda)} sin vencimiento`}
                                {vencido.length > 0 && ` · ${vencido.length} con cuotas vencidas`}
                            </p>
                        </CardContent>
                    </Card>
                );
            })}
        </div>
    );
}

export function IngresosExtraordinariosPanel({ ingresos, servicios = [] }: { ingresos: IngresoExtraordinario[]; servicios?: ServicioConvertible[] }) {
    const [vista, setVista] = useState<Vista>('PENDIENTES');
    const VISTAS: { value: Vista; label: string }[] = [
        { value: 'PENDIENTES', label: 'Pendientes' },
        { value: 'SALDADOS', label: 'Saldados' },
        { value: 'TODOS', label: 'Todos' },
        { value: 'ANULADOS', label: 'Anulados' },
    ];
    // Primero lo vencido y lo que vence antes; lo que no tiene fecha, al final de lo pendiente.
    const visibles = ingresos
        .filter((i) => perteneceAVista(i, vista))
        .sort((a, b) => {
            const clave = (i: IngresoExtraordinario) => (i.restante > 0 ? (i.proximoVencimiento ?? '9999-12-31') : '9999-99-99');
            return clave(a).localeCompare(clave(b)) || b.createdAt.toString().localeCompare(a.createdAt.toString());
        });

    return (
        <div className="space-y-4">
            <ResumenPendiente ingresos={ingresos} />
            <DataTable
                key={vista}
                columns={columnas}
                data={visibles}
                searchPlaceholder="Buscar Ingreso Extraordinario"
                filtros={
                    <BotoneraVistas
                        etiqueta="Vista de ingresos extraordinarios"
                        vistas={VISTAS.map((v) => ({ ...v, cantidad: ingresos.filter((i) => perteneceAVista(i, v.value)).length }))}
                        actual={vista}
                        onChange={setVista}
                    />
                }
                acciones={
                    <div className="flex flex-wrap gap-2">
                        <NuevoIngresoDialog />
                        {servicios.length > 0 && <ConvertirServicioDialog servicios={servicios} />}
                    </div>
                }
            />
        </div>
    );
}
