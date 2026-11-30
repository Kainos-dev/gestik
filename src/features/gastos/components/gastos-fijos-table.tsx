// src/features/gastos/components/gastos-fijos-table.tsx
'use client';

import { useTransition, type ReactNode } from 'react';
import { ColumnDef } from '@tanstack/react-table';
import { toast } from 'sonner';
import { Trash2 } from 'lucide-react';
import { GastoFijo } from '../types';
import { registrarGastoDelMes, eliminarGastoFijo } from '../actions';
import { equivalenteEnPesos } from '../services';
import { proximoPago } from '../calendario';
import { hoyEnArgentina } from '@/features/services/calendario';
import type { CotizacionCripto } from '@/lib/cotizacion-cripto';
import { formatCurrency } from '@/lib/moneda';
import { textoCotizacionArq } from './gastos-fijos-total';
import { DataTable } from '@/components/shared/data-table';
import { Badge } from '@/components/ui/badge';
import { EditarGastoFijoDialog } from './edit-gasto-fijo-dialog';
import { Button } from '@/components/ui/button';
import { CATEGORIA_GASTO_LABELS, FRECUENCIA_GASTO_LABELS, ORIGEN_FONDOS_LABELS } from '@/lib/constants';
import { formatDate } from '@/lib/utils';
import { MontoConMoneda } from '@/components/shared/monto-con-moneda';

function AccionRegistrar({ gastoFijo }: { gastoFijo: GastoFijo }) {
    const [isPending, startTransition] = useTransition();

    if (gastoFijo.estado !== 'ACTIVO' || !proximoPago(gastoFijo)) return null;

    return (
        <Button
            variant="outline"
            size="sm"
            disabled={isPending}
            onClick={() => {
                const periodo = gastoFijo.proximoVencimiento ? formatDate(gastoFijo.proximoVencimiento) : 'este período';
                const confirmado = window.confirm(
                    `¿Registrar "${gastoFijo.nombre}" (${periodo})?\n\nSe va a registrar en ${ORIGEN_FONDOS_LABELS[gastoFijo.origenFondos]} y el próximo vencimiento va a avanzar al siguiente período.`,
                );
                if (!confirmado) return;

                startTransition(async () => {
                    try {
                        const resultado = await registrarGastoDelMes(gastoFijo.id, gastoFijo.proximoVencimiento);
                        if (!resultado.ok) {
                            toast.error(resultado.error);
                            return;
                        }
                        toast.success('Gasto del período registrado');
                    } catch (error) {
                        toast.error('Ocurrió un error al registrar el gasto');
                        console.error(error);
                    }
                });
            }}
        >
            Registrar del mes
        </Button>
    );
}

function AccionEliminar({ gastoFijo }: { gastoFijo: GastoFijo }) {
    const [isPending, startTransition] = useTransition();

    return (
        <Button
            variant="ghost"
            size="icon"
            aria-label="Eliminar gasto fijo"
            disabled={isPending}
            onClick={() => {
                const confirmado = window.confirm(
                    `¿Eliminar "${gastoFijo.nombre}" de Gastos Fijos?\n\nNo se va a volver a generar automáticamente. Los gastos que ya se registraron a partir de él NO se borran: quedan como gastos sueltos en "Registro de Gastos".`,
                );
                if (!confirmado) return;

                startTransition(async () => {
                    try {
                        await eliminarGastoFijo(gastoFijo.id);
                        toast.success('Gasto fijo eliminado');
                    } catch (error) {
                        toast.error('Ocurrió un error al eliminar el gasto fijo');
                        console.error(error);
                    }
                });
            }}
        >
            <Trash2 className="h-4 w-4 text-destructive" />
        </Button>
    );
}

// Monto original y, si es en USD, su equivalente estimado en pesos con el dólar
// cripto venta (costo aproximado de ARQ; se recalcula con cada cotización y el
// monto en USD no cambia).
function CeldaMonto({ gastoFijo, cotizacion }: { gastoFijo: GastoFijo; cotizacion: CotizacionCripto | null }) {
    if (gastoFijo.moneda !== 'USD') return <MontoConMoneda monto={gastoFijo.monto} moneda={gastoFijo.moneda} />;
    const ars = equivalenteEnPesos(gastoFijo.monto, 'USD', cotizacion?.venta ?? null);
    return (
        <div>
            <MontoConMoneda monto={gastoFijo.monto} moneda="USD" />
            <p
                className={cotizacion?.desactualizada ? 'text-xs text-amber-500' : 'text-xs text-muted-foreground'}
                title={cotizacion ? textoCotizacionArq(cotizacion) : undefined}
            >
                {ars !== null
                    ? `≈ ${formatCurrency(ars, 'ARS')}`
                    : 'Sin cotización'}
            </p>
        </div>
    );
}

// Cuenta configurada; en ARQ los gastos en dólares salen del saldo en USDC.
function cuentaDePago(gastoFijo: GastoFijo): string {
    const cuenta = ORIGEN_FONDOS_LABELS[gastoFijo.origenFondos];
    return gastoFijo.origenFondos === 'ARQ' && gastoFijo.moneda === 'USD' ? `${cuenta} · USDC` : cuenta;
}

function CeldaFinaliza({ fechaFin }: { fechaFin: string | null }) {
    if (!fechaFin) return '—';
    return fechaFin < hoyEnArgentina() ? (
        <span className="text-muted-foreground">Finalizó el {formatDate(fechaFin)}</span>
    ) : (
        formatDate(fechaFin)
    );
}

const columnas = (cotizacion: CotizacionCripto | null): ColumnDef<GastoFijo>[] => [
    { accessorKey: 'nombre', header: 'Nombre' },
    {
        accessorKey: 'categoria',
        header: 'Categoría',
        cell: ({ row }) => CATEGORIA_GASTO_LABELS[row.original.categoria],
    },
    {
        accessorKey: 'monto',
        header: 'Monto',
        cell: ({ row }) => <CeldaMonto gastoFijo={row.original} cotizacion={cotizacion} />,
    },
    {
        id: 'cuenta',
        accessorFn: cuentaDePago,
        header: 'Cuenta de pago',
        cell: ({ row }) => <Badge variant="outline">{cuentaDePago(row.original)}</Badge>,
    },
    {
        accessorKey: 'frecuencia',
        header: 'Frecuencia',
        cell: ({ row }) => FRECUENCIA_GASTO_LABELS[row.original.frecuencia],
    },
    {
        accessorKey: 'proximoVencimiento',
        header: 'Próx. vencimiento',
        cell: ({ row }) => {
            // Sólo si va a generar un pago: pausado o terminado, no hay próximo.
            const proximo = row.original.estado === 'ACTIVO' ? proximoPago(row.original) : null;
            return proximo ? formatDate(proximo) : '—';
        },
    },
    {
        id: 'finaliza',
        header: 'Finaliza',
        cell: ({ row }) => <CeldaFinaliza fechaFin={row.original.fechaFin} />,
    },
    {
        id: 'acciones',
        header: '',
        cell: ({ row }) => (
            <div className="flex items-center justify-end gap-1">
                <EditarGastoFijoDialog gastoFijo={row.original} />
                <AccionRegistrar gastoFijo={row.original} />
                <AccionEliminar gastoFijo={row.original} />
            </div>
        ),
    },
];

export function GastosFijosTable({
    gastosFijos,
    cotizacion,
    acciones,
}: {
    gastosFijos: GastoFijo[];
    cotizacion: CotizacionCripto | null;
    acciones?: ReactNode; // en el mismo renglón que el buscador (ej. "+ Nuevo gasto fijo")
}) {
    return (
        <DataTable
            columns={columnas(cotizacion)}
            data={gastosFijos}
            searchPlaceholder="Buscar gasto fijo..."
            acciones={acciones}
        />
    );
}
