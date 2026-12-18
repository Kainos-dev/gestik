'use client';

import { useCallback, useState } from 'react';
import Link from 'next/link';
import { ArrowLeftRight, Bell, ChevronRight, HandCoins, Receipt, Wallet } from 'lucide-react';
import type { Cliente } from '@/features/clients/types';
import type { FilaDeCobro } from '@/features/cargos/filas';
import type { Deuda } from '@/features/deudas/types';
import type { OrigenFondos } from '@/features/gastos/types';
import type { MovimientoSaldo } from '@/features/balance-mensual/types';
import { ORIGEN_FONDOS_LABELS } from '@/lib/constants';
import { formatCurrency } from '@/lib/moneda';
import { HojaCuenta, HojaGasto, HojaIngreso, HojaPago, HojaTransferir, type PagoPendiente, type Saldos } from './hojas';

const ACCIONES = [
    { id: 'INGRESO', label: 'Registrar Ingreso', icono: HandCoins },
    { id: 'GASTO', label: 'Registrar Gasto', icono: Receipt },
    { id: 'PAGO', label: 'Registrar Pago', icono: Wallet },
    { id: 'TRANSFERIR', label: 'Transferir', icono: ArrowLeftRight },
] as const;

type Abierta = (typeof ACCIONES)[number]['id'] | OrigenFondos | null;

const usdc = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 6 });
const pesos = (n: number | null) => (n === null ? '—' : formatCurrency(n, 'ARS'));

export function PanelMovil({ hoy, avisos, clientes, cobros, pagos, deudas, saldos, movimientos }: {
    hoy: string;
    avisos: number | null;
    clientes: Cliente[];
    cobros: FilaDeCobro[];
    pagos: PagoPendiente[];
    deudas: Deuda[];
    saldos: Saldos;
    movimientos: Record<OrigenFondos, MovimientoSaldo[]>;
}) {
    const [abierta, setAbierta] = useState<Abierta>(null);
    const cerrar = useCallback(() => setAbierta(null), []);
    const asuntos =
        avisos === null
            ? 'No se pudieron calcular los avisos'
            : avisos === 0
              ? 'Todo al día'
              : `${avisos} ${avisos === 1 ? 'asunto requiere' : 'asuntos requieren'} atención`;

    return (
        // Entra entero en la pantalla; en un teléfono muy chico, antes que esconder algo, se desplaza.
        <div className="mx-auto flex h-full max-w-md flex-col gap-2 overflow-y-auto">
            <div className="flex shrink-0 items-center justify-between">
                <h1 className="text-lg font-semibold">Panel Móvil</h1>
                <Link href="/avisos" aria-label={`Avisos: ${asuntos}`} className="relative mr-1 flex size-10 items-center justify-center rounded-full border">
                    <Bell className="size-5" />
                    {avisos !== 0 && (
                        <span className="absolute -top-1 -right-1 min-w-5 rounded-full bg-primary px-1 text-center text-xs leading-5 font-semibold text-primary-foreground">
                            {avisos ?? '—'}
                        </span>
                    )}
                </Link>
            </div>

            <div className="grid max-h-52 min-h-28 flex-[4] grid-cols-2 grid-rows-2 gap-2">
                {ACCIONES.map(({ id, label, icono: Icono }) => (
                    <button key={id} type="button" onClick={() => setAbierta(id)}
                        className="flex flex-col items-center justify-center gap-1 rounded-xl border bg-card px-2 text-center text-sm leading-tight font-medium active:bg-muted">
                        <Icono className="size-6 text-primary" />
                        {label}
                    </button>
                ))}
            </div>

            <div className="flex max-h-60 min-h-[10.5rem] flex-[5] flex-col gap-2">
                {(['CUENTA', 'ARQ', 'CAJA_AHORRO'] as const).map((cuenta) => (
                    <button key={cuenta} type="button" onClick={() => setAbierta(cuenta)}
                        className="flex min-h-12 flex-1 items-center gap-2 rounded-xl border bg-card px-3 text-left active:bg-muted">
                        <span className="min-w-0 flex-1 text-sm text-muted-foreground">{ORIGEN_FONDOS_LABELS[cuenta]}</span>
                        <span className="text-right leading-tight">
                            <span className="block text-lg font-semibold tabular-nums">
                                {pesos(cuenta === 'ARQ' ? saldos.ARQ.ars : saldos[cuenta])}
                            </span>
                            {cuenta === 'ARQ' && (
                                <span className="block text-xs text-muted-foreground tabular-nums">
                                    {usdc.format(saldos.ARQ.usdc)} USDC
                                    {saldos.equivalenteUsd !== null && ` · total ≈ ${formatCurrency(saldos.equivalenteUsd, 'USD')}`}
                                </span>
                            )}
                        </span>
                        <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                    </button>
                ))}
            </div>

            <Link href="/avisos" className="flex h-12 shrink-0 items-center gap-3 rounded-xl border bg-card px-3 text-sm active:bg-muted">
                <Bell className="size-5 text-primary" />
                <span className="min-w-0 flex-1 truncate">{asuntos}</span>
                <ChevronRight className="size-4 text-muted-foreground" />
            </Link>

            {abierta === 'INGRESO' && <HojaIngreso cobros={cobros} clientes={clientes} onCerrar={cerrar} />}
            {abierta === 'GASTO' && <HojaGasto onCerrar={cerrar} />}
            {abierta === 'PAGO' && <HojaPago pagos={pagos} deudas={deudas} hoy={hoy} onCerrar={cerrar} />}
            {abierta === 'TRANSFERIR' && <HojaTransferir onCerrar={cerrar} />}
            {(abierta === 'CUENTA' || abierta === 'ARQ' || abierta === 'CAJA_AHORRO') && (
                <HojaCuenta cuenta={abierta} saldos={saldos} movimientos={movimientos[abierta]} onCerrar={cerrar} />
            )}
        </div>
    );
}
