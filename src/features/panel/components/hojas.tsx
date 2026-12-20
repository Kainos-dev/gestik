'use client';

import { useState } from 'react';
import { ArrowLeftRight, History, Minus, Plus, Scale, Search } from 'lucide-react';

import { Input } from '@/components/ui/input';
import { BotoneraVistas } from '@/components/shared/barra-herramientas';
import { ClienteColorDot } from '@/components/shared/cliente-color-dot';
import type { Cliente } from '@/features/clients/types';
import type { FilaDeCobro } from '@/features/cargos/filas';
import { PagoForm } from '@/features/pagos/components/pago-form';
import { CobroForm } from '@/features/ingresos-extraordinarios/components/cobro-form';
import { GastoForm } from '@/features/gastos/components/gasto-form';
import { PagoManualForm } from '@/features/gastos/components/pago-manual-dialog';
import type { OrigenFondos } from '@/features/gastos/types';
import type { PagoProgramado } from '@/features/gastos/vencimientos';
import { ReponerDeudaForm } from '@/features/deudas/components/reponer-deuda-form';
import type { Deuda } from '@/features/deudas/types';
import { MovimientoCuentaForm } from '@/features/balance-mensual/components/movimiento-cuenta-dialog';
import { AjustarSaldoForm } from '@/features/balance-mensual/components/ajustar-saldo-dialog';
import { formatearSaldo } from '@/features/balance-mensual/components/movimientos-tabla';
import type { MovimientoSaldo } from '@/features/balance-mensual/types';
import { ORIGEN_FONDOS_LABELS } from '@/lib/constants';
import { formatCurrency } from '@/lib/moneda';
import { formatDate } from '@/lib/utils';
import { HojaMovil } from './hoja-movil';

export interface PagoPendiente {
    gastoFijoId: string;
    nombre: string;
    origenFondos: OrigenFondos;
    pago: PagoProgramado;
}
export interface Saldos {
    CUENTA: number | null;
    CAJA_AHORRO: number | null;
    AHORRO: number | null;
    ARQ: { ars: number; usdc: number };
    equivalenteUsd: number | null;
}

const RENGLON = 'w-full rounded-lg border bg-card px-3 py-3 text-left active:bg-muted disabled:opacity-60';
const texto = (s: string) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
const coincide = (busqueda: string, ...campos: string[]) => texto(campos.join(' ')).includes(texto(busqueda.trim()));

function Buscador({ valor, onChange, placeholder }: { valor: string; onChange: (v: string) => void; placeholder: string }) {
    return (
        <div data-buscador className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input type="search" aria-label={placeholder} placeholder={placeholder} value={valor} className="pl-9"
                onChange={(e) => onChange(e.target.value)} />
        </div>
    );
}

export function HojaIngreso({ cobros, clientes, onCerrar }: { cobros: FilaDeCobro[]; clientes: Cliente[]; onCerrar: () => void }) {
    const [busqueda, setBusqueda] = useState('');
    // La fila se conserva aunque los datos se actualicen mientras se carga el ingreso.
    const [elegida, setElegida] = useState<FilaDeCobro | null>(null);
    const visibles = cobros.filter((f) => coincide(busqueda, f.clienteNombre, f.servicioNombre));
    return (
        <HojaMovil titulo="Registrar Ingreso" onCerrar={onCerrar} onVolver={elegida ? () => setElegida(null) : undefined}>
            {(guardado) =>
                elegida ? (
                    <div className="space-y-4">
                        <div className="rounded-lg border bg-muted/30 p-3">
                            <p className="flex items-center gap-2 font-medium">
                                {!elegida.extraordinario && <ClienteColorDot color={elegida.clienteColor} nombre={elegida.clienteNombre} />}
                                {elegida.clienteNombre} · {elegida.servicioNombre}
                            </p>
                            <p className="mt-1 text-sm text-muted-foreground">
                                {elegida.extraordinario
                                    ? `Ingreso extraordinario${elegida.extraordinario.cuota ? ` · cuota ${elegida.extraordinario.cuota.numero} de ${elegida.extraordinario.cuota.total}` : ''} · ${elegida.extraordinario.sinVencimiento ? 'Sin Vencimiento' : `vence el ${formatDate(elegida.cobro)}`}`
                                    : `${elegida.cargo ? 'Cargo' : 'Cobro programado'} del ${formatDate(elegida.cobro)}`}
                            </p>
                            <dl className="mt-2 grid grid-cols-3 gap-2 text-sm">
                                {([['Total', elegida.monto], ['Cobrado', elegida.cubierto], ['Restante', elegida.restante]] as const).map(
                                    ([nombre, monto]) => (
                                        <div key={nombre}>
                                            <dt className="text-xs text-muted-foreground">{nombre}</dt>
                                            <dd className="font-semibold tabular-nums">{formatCurrency(monto, elegida.moneda)}</dd>
                                        </div>
                                    )
                                )}
                            </dl>
                        </div>
                        {elegida.extraordinario ? (
                            <CobroForm ingreso={elegida.extraordinario.ingreso} compacto onSuccess={guardado} />
                        ) : (
                            <PagoForm
                                clientes={clientes}
                                clienteIdFijo={elegida.clienteId}
                                servicioIdFijo={elegida.servicioId}
                                montoSugerido={elegida.restante}
                                compacto
                                onSuccess={guardado}
                            />
                        )}
                    </div>
                ) : (
                    <div className="space-y-3">
                        <Buscador valor={busqueda} onChange={setBusqueda} placeholder="Buscar cliente o servicio" />
                        {visibles.length === 0 && <p className="text-sm text-muted-foreground">No hay cobros pendientes.</p>}
                        {visibles.map((f) => (
                            <button key={f.clave} type="button" className={RENGLON} disabled={f.antes !== null} onClick={() => setElegida(f)}>
                                <span className="flex items-center gap-2">
                                    {f.extraordinario ? <span className="rounded border border-dashed px-1 text-[10px] text-muted-foreground">Extra</span> : <ClienteColorDot color={f.clienteColor} nombre={f.clienteNombre} />}
                                    <span className="min-w-0 flex-1 truncate font-medium">{f.clienteNombre}</span>
                                    <span className="font-semibold tabular-nums">{formatCurrency(f.restante, f.moneda)}</span>
                                </span>
                                <span className="mt-1 block text-xs text-muted-foreground">
                                    {f.servicioNombre}{f.extraordinario?.cuota ? ` (cuota ${f.extraordinario.cuota.numero}/${f.extraordinario.cuota.total})` : ''} · {f.extraordinario ? (f.extraordinario.sinVencimiento ? 'Sin Vencimiento' : `Vence ${formatDate(f.cobro)}`) : `${f.cargo ? 'Cargo' : 'Programado'} ${formatDate(f.cobro)}`}
                                    {f.cubierto > 0 && ` · cobrado ${formatCurrency(f.cubierto, f.moneda)}`}
                                    {f.antes && ` · ${f.antes}`}
                                </span>
                            </button>
                        ))}
                    </div>
                )
            }
        </HojaMovil>
    );
}

export function HojaGasto({ onCerrar }: { onCerrar: () => void }) {
    return (
        <HojaMovil titulo="Registrar Gasto" onCerrar={onCerrar}>
            {(guardado) => <GastoForm compacto onSuccess={guardado} />}
        </HojaMovil>
    );
}

type FiltroPago = 'TODOS' | 'FIJOS' | 'DEUDAS';

export function HojaPago({ pagos, deudas, hoy, onCerrar }: {
    pagos: PagoPendiente[]; deudas: Deuda[]; hoy: string; onCerrar: () => void;
}) {
    const [filtro, setFiltro] = useState<FiltroPago>('TODOS');
    const [busqueda, setBusqueda] = useState('');
    const [pago, setPago] = useState<PagoPendiente | null>(null);
    const [deuda, setDeuda] = useState<Deuda | null>(null);
    const fijos = filtro === 'DEUDAS' ? [] : pagos.filter((p) => coincide(busqueda, p.nombre));
    const aReponer =
        filtro === 'FIJOS' ? [] : deudas.filter((d) => coincide(busqueda, d.descripcion, d.integranteNombre ?? ''));
    const volver = () => {
        setPago(null);
        setDeuda(null);
    };

    return (
        <HojaMovil titulo="Registrar Pago" onCerrar={onCerrar} onVolver={pago || deuda ? volver : undefined}>
            {(guardado) =>
                pago ? (
                    <div className="space-y-4">
                        <p className="rounded-lg border bg-muted/30 p-3 text-sm">
                            <span className="font-medium">{pago.nombre}</span>
                            <br />
                            Vence el {formatDate(pago.pago.vencimiento)}: {formatCurrency(pago.pago.monto, pago.pago.moneda)}
                        </p>
                        <PagoManualForm gastoFijoId={pago.gastoFijoId} origenFondos={pago.origenFondos} pago={pago.pago}
                            confirmar onListo={guardado} />
                    </div>
                ) : deuda ? (
                    <div className="space-y-4">
                        <p className="rounded-lg border bg-muted/30 p-3 text-sm font-medium">
                            {deuda.integranteNombre} · {deuda.descripcion}
                        </p>
                        <ReponerDeudaForm deuda={deuda} confirmar onSuccess={guardado} />
                    </div>
                ) : (
                    <div className="space-y-3">
                        <BotoneraVistas
                            etiqueta="Tipo de pago"
                            vistas={[
                                { value: 'TODOS', label: 'Todos', cantidad: pagos.length + deudas.length },
                                { value: 'FIJOS', label: 'Gastos Fijos', cantidad: pagos.length },
                                { value: 'DEUDAS', label: 'Deudas', cantidad: deudas.length },
                            ]}
                            actual={filtro}
                            onChange={setFiltro}
                        />
                        <Buscador valor={busqueda} onChange={setBusqueda} placeholder="Buscar" />
                        {fijos.length + aReponer.length === 0 && (
                            <p className="text-sm text-muted-foreground">No hay nada para pagar.</p>
                        )}
                        {fijos.map((p) => (
                            <button key={`${p.gastoFijoId}-${p.pago.vencimiento}`} type="button" className={RENGLON} onClick={() => setPago(p)}>
                                <span className="flex gap-2">
                                    <span className="min-w-0 flex-1 truncate font-medium">{p.nombre}</span>
                                    <span className="font-semibold tabular-nums">{formatCurrency(p.pago.monto, p.pago.moneda)}</span>
                                </span>
                                <span className="mt-1 block text-xs text-muted-foreground">
                                    Gasto fijo · {p.pago.vencimiento < hoy ? 'Venció' : 'Vence'} el {formatDate(p.pago.vencimiento)}
                                </span>
                            </button>
                        ))}
                        {aReponer.map((d) => (
                            <button key={d.id} type="button" className={RENGLON} onClick={() => setDeuda(d)}>
                                <span className="flex gap-2">
                                    <span className="min-w-0 flex-1 truncate font-medium">{d.descripcion}</span>
                                    <span className="font-semibold tabular-nums">
                                        {formatCurrency(Math.round((d.montoTotal - d.montoRepuesto) * 100) / 100, d.moneda)}
                                    </span>
                                </span>
                                <span className="mt-1 block text-xs text-muted-foreground">Deuda con {d.integranteNombre}</span>
                            </button>
                        ))}
                    </div>
                )
            }
        </HojaMovil>
    );
}

const CUENTAS: OrigenFondos[] = ['CUENTA', 'ARQ', 'CAJA_AHORRO', 'AHORRO'];

export function HojaTransferir({ onCerrar }: { onCerrar: () => void }) {
    const [origen, setOrigen] = useState<OrigenFondos | null>(null);
    const [operacionId] = useState(() => crypto.randomUUID());
    return (
        <HojaMovil titulo="Transferir" onCerrar={onCerrar} onVolver={origen ? () => setOrigen(null) : undefined}>
            {(guardado) =>
                origen ? (
                    <div className="space-y-4">
                        <p className="rounded-lg border bg-muted/30 p-3 text-sm">
                            Desde <strong>{ORIGEN_FONDOS_LABELS[origen]}</strong>, en pesos (ARS).
                        </p>
                        <MovimientoCuentaForm tipo="TRANSFERENCIA" cuenta={origen} operacionId={operacionId} confirmar onSuccess={guardado} />
                    </div>
                ) : (
                    <div className="space-y-3">
                        <p className="text-sm text-muted-foreground">¿De qué cuenta sale?</p>
                        {CUENTAS.map((cuenta) => (
                            <button key={cuenta} type="button" className={RENGLON} onClick={() => setOrigen(cuenta)}>
                                <span className="font-medium">{ORIGEN_FONDOS_LABELS[cuenta]}</span>
                            </button>
                        ))}
                    </div>
                )
            }
        </HojaMovil>
    );
}

// En un celular no entran las cuatro columnas de la tabla: un renglón por movimiento.
function ListaDeMovimientos({ movimientos }: { movimientos: MovimientoSaldo[] }) {
    if (movimientos.length === 0) return <p className="text-sm text-muted-foreground">Todavía no hay movimientos.</p>;
    return (
        <ul className="divide-y text-sm">
            {movimientos.map((m) => (
                <li key={`${m.id}-${m.monedaSaldo}`} className="flex gap-3 py-3">
                    <div className="min-w-0 flex-1">
                        <p className="break-words">{m.nombre}</p>
                        <p className="text-xs text-muted-foreground">
                            {formatDate(m.fecha)}
                            {m.conversionArq &&
                                ` · ${formatCurrency(m.conversionArq.usd, 'USD')} convertidos (estimado, sin confirmar)`}
                        </p>
                    </div>
                    <div className="text-right whitespace-nowrap">
                        <p className={m.montoOriginal >= 0 ? 'text-green-500' : 'text-red-500'}>
                            {m.monto === null ? 'Sin cotización' : `${m.monto >= 0 ? '+' : ''}${formatearSaldo(m.monto, m.monedaSaldo)}`}
                        </p>
                        <p className="text-xs text-muted-foreground">Saldo {formatearSaldo(m.saldo, m.monedaSaldo)}</p>
                    </div>
                </li>
            ))}
        </ul>
    );
}

const ACCIONES = [
    { id: 'VER', label: 'Ver movimientos', icono: History },
    { id: 'INGRESO', label: 'Ingresar dinero', icono: Plus },
    { id: 'RETIRO', label: 'Retirar dinero', icono: Minus },
    { id: 'TRANSFERENCIA', label: 'Transferir', icono: ArrowLeftRight },
    { id: 'AJUSTE', label: 'Ajustar Saldo', icono: Scale },
] as const;

export function HojaCuenta({ cuenta, saldos, movimientos, onCerrar }: {
    cuenta: OrigenFondos; saldos: Saldos; movimientos: MovimientoSaldo[]; onCerrar: () => void;
}) {
    const [accion, setAccion] = useState<{ id: (typeof ACCIONES)[number]['id']; operacionId: string } | null>(null);
    const ars = cuenta === 'ARQ' ? saldos.ARQ.ars : saldos[cuenta];
    const nombre = ORIGEN_FONDOS_LABELS[cuenta];
    const titulo = accion ? `${ACCIONES.find((a) => a.id === accion.id)!.label} · ${nombre}` : nombre;

    return (
        <HojaMovil titulo={titulo} onCerrar={onCerrar} onVolver={accion ? () => setAccion(null) : undefined}>
            {(guardado) =>
                !accion ? (
                    <div className="space-y-2">
                        {ACCIONES.map(({ id, label, icono: Icono }) => (
                            <button key={id} type="button" className={`${RENGLON} flex items-center gap-3 font-medium`}
                                disabled={id === 'AJUSTE' && ars === null}
                                onClick={() => setAccion({ id, operacionId: crypto.randomUUID() })}>
                                <Icono className="size-5 text-primary" />
                                {label}
                            </button>
                        ))}
                        <p className="pt-2 text-xs text-muted-foreground">
                            Ingresar dinero no registra un cobro a un cliente: para eso usá Registrar Ingreso.
                            {cuenta === 'ARQ' && ' Retirar USDC cuenta como un pago: si no alcanzan, sale de los pesos.'}
                        </p>
                    </div>
                ) : accion.id === 'VER' ? (
                    <ListaDeMovimientos movimientos={movimientos} />
                ) : accion.id === 'AJUSTE' ? (
                    <AjustarSaldoForm cuenta={cuenta} ars={ars!} usdc={cuenta === 'ARQ' ? saldos.ARQ.usdc : undefined}
                        operacionId={accion.operacionId} confirmar onListo={guardado} />
                ) : (
                    <MovimientoCuentaForm key={accion.id} tipo={accion.id} cuenta={cuenta} operacionId={accion.operacionId}
                        confirmar onSuccess={guardado} />
                )
            }
        </HojaMovil>
    );
}
