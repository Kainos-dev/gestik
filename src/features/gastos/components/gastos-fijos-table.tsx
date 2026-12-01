// src/features/gastos/components/gastos-fijos-table.tsx
'use client';

import { useState, useTransition, type ReactNode } from 'react';
import { ColumnDef } from '@tanstack/react-table';
import { toast } from 'sonner';
import { Trash2 } from 'lucide-react';
import { GastoFijo } from '../types';
import { eliminarGastoFijo } from '../actions';
import { equivalenteEnPesos } from '../services';
import { proximoPago } from '../calendario';
import { montoDelPago, tieneCuotasGeneradas } from '../cuotas';
import { pagoARegistrar, pagosPendientes } from '../vencimientos';
import { PagoManualButton } from './pago-manual-dialog';
import { hoyEnArgentina } from '@/features/services/calendario';
import type { CotizacionCripto } from '@/lib/cotizacion-cripto';
import { formatCurrency } from '@/lib/moneda';
import { textoCotizacionArq } from './gastos-fijos-total';
import { BotonVigencia, DetalleVigencia } from '@/features/vigencia/components/vigencia-dialog';
import { vigenciaDeGastoFijo } from './vigencia-gasto-fijo';
import { BotoneraVistas } from '@/components/shared/barra-herramientas';
import { DataTable } from '@/components/shared/data-table';
import { StatusBadge } from '@/components/shared/status-badge';
import { Badge } from '@/components/ui/badge';
import { EditarGastoFijoDialog } from './edit-gasto-fijo-dialog';
import { Button } from '@/components/ui/button';
import {
    CATEGORIA_GASTO_LABELS,
    FRECUENCIA_GASTO_LABELS,
    MODALIDAD_PAGO_LABELS,
    ORIGEN_FONDOS_LABELS,
} from '@/lib/constants';
import { formatDate } from '@/lib/utils';
import { MontoConMoneda } from '@/components/shared/monto-con-moneda';

function AccionEliminar({ gastoFijo }: { gastoFijo: GastoFijo }) {
    const [isPending, startTransition] = useTransition();
    const esPlan = gastoFijo.cuotas !== null;
    // Con cuotas registradas (o anuladas) es un compromiso en curso: no se elimina.
    if (esPlan && tieneCuotasGeneradas(gastoFijo)) return null;

    return (
        <Button
            variant="ghost"
            size="icon"
            aria-label="Eliminar gasto fijo"
            disabled={isPending}
            onClick={() => {
                const confirmado = window.confirm(
                    `¿Eliminar "${gastoFijo.nombre}" de Gastos Fijos?\n\n${esPlan ? `Todavía no tiene cuotas registradas: no se va a generar ninguna de las ${gastoFijo.cuotas}, y queda una copia del plan en el historial interno. ` : 'No se va a volver a generar automáticamente. '}Los gastos que ya se registraron a partir de él NO se borran: quedan como gastos sueltos en el Historial de Gastos.`,
                );
                if (!confirmado) return;

                startTransition(async () => {
                    try {
                        const resultado = await eliminarGastoFijo(gastoFijo.id);
                        if (!resultado.ok) {
                            toast.error(resultado.error, { duration: 10000 });
                            return;
                        }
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
    // En un plan, la próxima cuota (puede tener un centavo más que las últimas).
    const proximo = proximoPago(gastoFijo);
    const monto = proximo ? montoDelPago(gastoFijo, proximo) : gastoFijo.monto;
    if (gastoFijo.moneda !== 'USD') return <MontoConMoneda monto={monto} moneda={gastoFijo.moneda} />;
    const ars = equivalenteEnPesos(monto, 'USD', cotizacion?.venta ?? null);
    return (
        <div>
            <MontoConMoneda monto={monto} moneda="USD" />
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

// Total de la compra y avance del plan. Una cuota anulada sigue pendiente hasta
// que se la restaura.
function ResumenCuotas({ gastoFijo: g }: { gastoFijo: GastoFijo }) {
    if (g.cuotas === null || g.montoTotal === null) return null;
    return (
        <p className="text-xs text-muted-foreground">
            Total {formatCurrency(g.montoTotal, g.moneda)} en {g.cuotas} cuotas
            <br />
            Pagadas: {g.cuotasPagadas} · Pendientes: {g.cuotas - g.cuotasPagadas}
            {g.cuotasAnuladas > 0 && ` (anuladas: ${g.cuotasAnuladas})`}
            {g.cuotasPagadas > 0 && (
                <>
                    <br />
                    Ya pagado: {formatCurrency(g.totalPagado, g.moneda)}
                </>
            )}
        </p>
    );
}

// Cuenta configurada; en ARQ los gastos en dólares salen del saldo en USDC.
function cuentaDePago(gastoFijo: GastoFijo): string {
    const cuenta = ORIGEN_FONDOS_LABELS[gastoFijo.origenFondos];
    return gastoFijo.origenFondos === 'ARQ' && gastoFijo.moneda === 'USD' ? `${cuenta} · USDC` : cuenta;
}

// Los vencimientos manuales sin pagar, aunque el gasto fijo ya no esté activo.
function PagosSinHacer({ gastoFijo }: { gastoFijo: GastoFijo }) {
    const hoy = hoyEnArgentina();
    return pagosPendientes(gastoFijo, hoy).map(({ vencimiento }) => (
        <p key={vencimiento} className={vencimiento < hoy ? 'text-xs text-red-400' : 'text-xs text-amber-500'}>
            {vencimiento < hoy ? 'Sin pagar: ' : 'Vence hoy: '}
            {formatDate(vencimiento)}
        </p>
    ));
}

function AccionPagar({ gastoFijo }: { gastoFijo: GastoFijo }) {
    const pago = pagoARegistrar(gastoFijo, hoyEnArgentina());
    if (!pago) return null;
    const { id, nombre, cuotas, origenFondos } = gastoFijo;
    return <PagoManualButton gastoFijoId={id} {...{ nombre, cuotas, origenFondos, pago }} />;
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
    {
        accessorKey: 'nombre',
        header: 'Nombre',
        cell: ({ row }) => (
            <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                    {row.original.nombre}
                    <StatusBadge value={row.original.estadoEfectivo} />
                </div>
                <DetalleVigencia {...row.original} />
            </div>
        ),
    },
    {
        accessorKey: 'categoria',
        header: 'Categoría',
        cell: ({ row }) => CATEGORIA_GASTO_LABELS[row.original.categoria],
    },
    {
        accessorKey: 'monto',
        header: 'Monto',
        cell: ({ row }) => (
            <>
                <CeldaMonto gastoFijo={row.original} cotizacion={cotizacion} />
                <ResumenCuotas gastoFijo={row.original} />
            </>
        ),
    },
    {
        id: 'cuenta',
        accessorFn: (g) => `${cuentaDePago(g)} ${MODALIDAD_PAGO_LABELS[g.modalidadPago]}`,
        header: 'Cuenta y Modalidad',
        cell: ({ row }) => (
            <div className="space-y-1">
                <Badge variant="outline">{cuentaDePago(row.original)}</Badge>
                <p className="text-xs text-muted-foreground">
                    {MODALIDAD_PAGO_LABELS[row.original.modalidadPago]}
                </p>
            </div>
        ),
    },
    {
        accessorKey: 'frecuencia',
        header: 'Frecuencia',
        cell: ({ row }) => (
            <span className="inline-block max-w-24 whitespace-normal">
                {FRECUENCIA_GASTO_LABELS[row.original.frecuencia]}
            </span>
        ),
    },
    {
        accessorKey: 'proximoVencimiento',
        header: 'Próx. Vencimiento',
        cell: ({ row }) => {
            // Sólo si va a generar un pago: desactivado sin fecha de reactivación o terminado, no hay próximo.
            const proximo = row.original.estado === 'ACTIVO' ? proximoPago(row.original) : null;
            return (
                <>
                    {proximo ? formatDate(proximo) : '—'}
                    <PagosSinHacer gastoFijo={row.original} />
                </>
            );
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
            <div className="flex flex-col items-end gap-1">
                <AccionPagar gastoFijo={row.original} />
                <div className="flex items-center justify-end gap-1">
                    <EditarGastoFijoDialog gastoFijo={row.original} />
                    <BotonVigencia datos={vigenciaDeGastoFijo(row.original)} />
                    <AccionEliminar gastoFijo={row.original} />
                </div>
            </div>
        ),
    },
];

type Vista = 'ACTIVOS' | 'DESACTIVADOS' | 'TODOS';

const VISTAS: { value: Vista; label: string }[] = [
    { value: 'ACTIVOS', label: 'Activos' },
    { value: 'DESACTIVADOS', label: 'Desactivados' },
    { value: 'TODOS', label: 'Todos' },
];

// Los finalizados sólo aparecen en "Todos", como en Servicios.
function perteneceAVista(gastoFijo: GastoFijo, vista: Vista): boolean {
    if (vista === 'TODOS') return true;
    return gastoFijo.estadoEfectivo === (vista === 'ACTIVOS' ? 'ACTIVO' : 'PAUSADO');
}

export function GastosFijosTable({
    gastosFijos,
    cotizacion,
    acciones,
}: {
    gastosFijos: GastoFijo[];
    cotizacion: CotizacionCripto | null;
    acciones?: ReactNode; // en el mismo renglón que el buscador (ej. "+ Nuevo gasto fijo")
}) {
    const [vista, setVista] = useState<Vista>('ACTIVOS');

    return (
        <DataTable
            columns={columnas(cotizacion)}
            data={gastosFijos.filter((g) => perteneceAVista(g, vista))}
            searchPlaceholder="Buscar gasto fijo..."
            filtros={
                <BotoneraVistas
                    etiqueta="Vista de gastos fijos"
                    vistas={VISTAS.map((v) => ({
                        ...v,
                        cantidad: gastosFijos.filter((g) => perteneceAVista(g, v.value)).length,
                    }))}
                    actual={vista}
                    onChange={setVista}
                />
            }
            acciones={acciones}
        />
    );
}
