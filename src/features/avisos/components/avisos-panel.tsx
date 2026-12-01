'use client';

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { BotoneraVistas } from '@/components/shared/barra-herramientas';
import { ClienteColorDot } from '@/components/shared/cliente-color-dot';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { RegistrarPagoCargoButton } from '@/features/cargos/components/registrar-pago-cargo-button';
import type { Cliente } from '@/features/clients/types';
import { PagoManualButton } from '@/features/gastos/components/pago-manual-dialog';
import { hoyEnArgentina } from '@/features/services/calendario';
import { ORIGEN_FONDOS_LABELS } from '@/lib/constants';
import { formatCurrency } from '@/lib/moneda';
import { cn, formatDate } from '@/lib/utils';
import { DIAS_AVISO_SALDO, DIAS_DETALLE_SALDO, DIAS_PROXIMOS_PAGOS } from '../motor';
import type { Aviso, AvisoCobro, AvisoPago, AvisoResuelto, Avisos, AvisoSaldo } from '../types';

const ESTILOS = {
    rojo: 'border-red-200 bg-red-100 text-red-700',
    amarillo: 'border-yellow-200 bg-yellow-100 text-yellow-700',
    verde: 'border-green-200 bg-green-100 text-green-700',
    gris: 'text-muted-foreground',
};

function Fila({
    etiqueta,
    estilo,
    titulo,
    detalle,
    monto,
    accion,
    children,
}: {
    etiqueta: string;
    estilo: keyof typeof ESTILOS;
    titulo: ReactNode;
    detalle?: ReactNode;
    monto?: ReactNode;
    accion?: ReactNode;
    children?: ReactNode;
}) {
    return (
        <li className="space-y-3 px-4 py-3.5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2 font-medium">
                        <Badge variant="outline" className={ESTILOS[estilo]}>
                            {etiqueta}
                        </Badge>
                        {titulo}
                    </div>
                    {detalle && <div className="text-xs text-muted-foreground">{detalle}</div>}
                </div>
                {(monto || accion) && (
                    <div className="flex shrink-0 items-center justify-between gap-3">
                        {monto && <span className="text-base font-semibold">{monto}</span>}
                        {accion}
                    </div>
                )}
            </div>
            {children}
        </li>
    );
}

// Los cargos de cada servicio van juntos y se cobran juntos: un ingreso cubre
// primero el cargo más viejo, así que no se puede elegir uno solo.
function FilaCobro({ aviso, clientes }: { aviso: AvisoCobro; clientes: Cliente[] }) {
    return (
        <Fila
            etiqueta="Cobro vencido"
            estilo="rojo"
            titulo={
                <span className="flex items-center gap-2">
                    <ClienteColorDot color={aviso.clienteColor} nombre={aviso.titulo} />
                    {aviso.titulo}
                </span>
            }
            detalle="Importe vencido. Un ingreso cubre primero el cargo más antiguo del servicio."
            monto={aviso.totales.map((t) => formatCurrency(t.monto, t.moneda)).join(' + ')}
        >
            <ul className="space-y-2 rounded-md border p-3">
                {aviso.servicios.map((s) => (
                    <li
                        key={s.servicioId}
                        className="flex flex-col gap-2 border-b pb-2 last:border-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                    >
                        <div className="min-w-0">
                            <p className="text-sm">{s.nombre}</p>
                            <ul className="text-xs text-muted-foreground">
                                {s.cargos.map((c) => (
                                    <li key={c.id}>
                                        Venció el {formatDate(c.vencimiento)}: falta{' '}
                                        {formatCurrency(c.saldo, s.moneda)}
                                        {c.saldo < c.monto && ` de ${formatCurrency(c.monto, s.moneda)}`}
                                    </li>
                                ))}
                            </ul>
                            {s.pendiente > s.vencido && (
                                <p className="text-xs text-muted-foreground">
                                    Con lo que todavía no venció, el servicio debe{' '}
                                    {formatCurrency(s.pendiente, s.moneda)}: es el monto que se sugiere.
                                </p>
                            )}
                        </div>
                        <RegistrarPagoCargoButton
                            clienteId={aviso.clienteId}
                            servicioId={s.servicioId}
                            montoSugerido={s.pendiente}
                            clientes={clientes}
                        />
                    </li>
                ))}
            </ul>
        </Fila>
    );
}

function FilaPago({ aviso }: { aviso: AvisoPago }) {
    const hoy = hoyEnArgentina();
    const vencido = aviso.vencimiento < hoy;
    return (
        <Fila
            etiqueta={vencido ? 'Pago vencido' : aviso.vencimiento === hoy ? 'Vence hoy' : 'Por vencer'}
            estilo={vencido ? 'rojo' : aviso.vencimiento === hoy ? 'amarillo' : 'gris'}
            titulo={aviso.titulo}
            detalle={
                <>
                    Pago Manual
                    {aviso.numeroCuota && ` · Cuota ${aviso.numeroCuota} de ${aviso.cuotas}`} ·{' '}
                    {vencido ? 'Venció' : 'Vence'} el {formatDate(aviso.vencimiento)} ·{' '}
                    {ORIGEN_FONDOS_LABELS[aviso.origenFondos]}
                </>
            }
            monto={formatCurrency(aviso.monto, aviso.moneda)}
            accion={
                <PagoManualButton
                    gastoFijoId={aviso.gastoFijoId}
                    nombre={aviso.titulo}
                    cuotas={aviso.cuotas}
                    origenFondos={aviso.origenFondos}
                    pago={aviso}
                    variant={vencido ? 'default' : 'outline'}
                />
            }
        />
    );
}

const formatUsdc = (monto: number) => `${monto.toLocaleString('es-AR', { maximumFractionDigits: 6 })} USDC`;

// En ARQ también en pesos, que es lo que normalmente se carga.
function Faltante({ monto, aviso }: { monto: number; aviso: AvisoSaldo }) {
    const venta = aviso.situacion?.arq?.cotizacion.venta;
    return (
        <>
            <strong>{formatCurrency(monto, aviso.moneda)}</strong>
            {venta && monto > 0 && <> (≈ {formatCurrency(Math.ceil(monto * venta), 'ARS')})</>}
        </>
    );
}

function DetalleSaldo({ aviso, situacion }: { aviso: AvisoSaldo; situacion: NonNullable<AvisoSaldo['situacion']> }) {
    const { moneda } = aviso;
    const { arq } = situacion;
    return (
        <Dialog>
            <DialogTrigger render={<Button size="sm">Ver detalle</Button>} />
            <DialogContent className="max-h-[95vh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>{aviso.titulo}</DialogTitle>
                    <DialogDescription>
                        {arq ? 'Capacidad de pago estimada' : 'Saldo en Gestik'}:{' '}
                        {formatCurrency(situacion.saldo, moneda)}. No cuenta cobros que todavía no entraron ni pagos
                        manuales sin registrar.
                    </DialogDescription>
                </DialogHeader>
                {arq && (
                    <p className="text-sm">
                        {formatCurrency(arq.ars, 'ARS')} a {formatCurrency(arq.cotizacion.venta, 'ARS')} por dólar
                        {arq.usdc !== 0 && <> {arq.usdc > 0 ? 'más' : 'menos'} {formatUsdc(Math.abs(arq.usdc))}</>}.
                        <span className="block text-xs text-muted-foreground">
                            Dólar cripto venta del {fechaYHora(new Date(arq.cotizacion.actualizadaAt))}
                            {arq.cotizacion.desactualizada && ' (desactualizado)'} · Es una estimación: cambia con la
                            cotización y no incluye comisiones de ARQ.
                        </span>
                    </p>
                )}
                {situacion.debitos.length > 0 && (
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead>Débito</TableHead>
                                <TableHead className="text-right">Monto</TableHead>
                                <TableHead className="text-right">
                                    {arq ? 'Capacidad Restante' : 'Saldo Proyectado'}
                                </TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {situacion.debitos.map((d) => (
                                <TableRow key={`${d.nombre}-${d.fecha}`}>
                                    <TableCell className="whitespace-normal">
                                        {d.nombre}
                                        <p className="text-xs text-muted-foreground">{formatDate(d.fecha)}</p>
                                    </TableCell>
                                    <TableCell className="text-right tabular-nums">
                                        {formatCurrency(d.monto, moneda)}
                                    </TableCell>
                                    <TableCell
                                        className={cn('text-right tabular-nums', !d.cubierto && 'text-red-400')}
                                    >
                                        {formatCurrency(d.saldo, moneda)}
                                    </TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                )}
                <div className="space-y-1 text-sm">
                    <p>
                        Falta para los próximos {DIAS_AVISO_SALDO} días:{' '}
                        <Faltante monto={situacion.faltante7} aviso={aviso} />
                    </p>
                    <p>
                        Falta para los próximos {DIAS_DETALLE_SALDO} días:{' '}
                        <Faltante monto={situacion.faltante30} aviso={aviso} />
                    </p>
                </div>
                {arq && (
                    <p className="text-xs text-muted-foreground">
                        ARQ convierte los pesos que hagan falta al pagar un servicio en dólares. Podés cubrir lo que
                        falta cargando pesos o USDC.
                    </p>
                )}
                <p className="text-xs text-muted-foreground">
                    Gestik registra los débitos automáticos en su fecha, pero no puede confirmar si el proveedor los
                    cobró. Si uno no se hizo, anulalo en Historial de Gastos.
                </p>
                <Button nativeButton={false} render={<Link href="/dashboard" />}>
                    Cargar saldo en Balance Mensual
                </Button>
            </DialogContent>
        </Dialog>
    );
}

function FilaSaldo({ aviso }: { aviso: AvisoSaldo }) {
    const { situacion, moneda } = aviso;
    const proximo = situacion?.debitos.find((d) => !d.cubierto);
    return (
        <Fila
            etiqueta={
                !situacion
                    ? 'Saldo sin comprobar'
                    : `${situacion.negativo ? (situacion.arq ? 'Sin fondos' : 'Saldo negativo') : 'Saldo insuficiente'}${aviso.nivel === 'URGENTE' ? ' · Urgente' : ''}`
            }
            estilo={aviso.nivel === 'URGENTE' ? 'rojo' : 'amarillo'}
            titulo={aviso.titulo}
            detalle={
                <>
                    {aviso.detalle}.
                    {situacion &&
                        ` ${situacion.arq ? 'Capacidad estimada' : 'Saldo'}: ${formatCurrency(situacion.saldo, moneda)}.`}
                    {proximo && ` No alcanza para ${proximo.nombre}, el ${formatDate(proximo.fecha)}.`}
                </>
            }
            monto={situacion && `Faltan ${situacion.arq ? '≈ ' : ''}${formatCurrency(situacion.faltante7, moneda)}`}
            accion={
                situacion ? (
                    <DetalleSaldo aviso={aviso} situacion={situacion} />
                ) : (
                    <Button size="sm" variant="outline" nativeButton={false} render={<Link href="/dashboard" />}>
                        Ver cuentas
                    </Button>
                )
            }
        />
    );
}

function Lista({ vacio, children }: { vacio: string; children: ReactNode[] }) {
    return (
        <Card className="py-0">
            {children.length === 0 ? (
                <p className="py-10 text-center text-sm text-muted-foreground">{vacio}</p>
            ) : (
                <ul className="divide-y">{children}</ul>
            )}
        </Card>
    );
}

type Vista = 'PENDIENTES' | 'PROXIMOS' | 'RESUELTOS';
type Tipo = 'TODOS' | Aviso['tipo'];

const TIPOS: { value: Tipo; label: string }[] = [
    { value: 'TODOS', label: 'Todos' },
    { value: 'COBRO', label: 'Cobros' },
    { value: 'PAGO', label: 'Pagos' },
    { value: 'SALDO', label: 'Saldos' },
];

const fechaYHora = (fecha: Date) =>
    new Date(fecha).toLocaleString('es-AR', {
        timeZone: 'America/Argentina/Buenos_Aires',
        dateStyle: 'short',
        timeStyle: 'short',
    });

export function AvisosPanel({
    avisos: { pendientes, proximos },
    resueltos,
    clientes,
}: {
    avisos: Avisos;
    resueltos: AvisoResuelto[];
    clientes: Cliente[];
}) {
    const [vista, setVista] = useState<Vista>('PENDIENTES');
    const [tipo, setTipo] = useState<Tipo>('TODOS');
    const delTipo = (t: Tipo) => pendientes.filter((a) => t === 'TODOS' || a.tipo === t);

    return (
        <div className="space-y-4">
            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:justify-between">
                <BotoneraVistas
                    etiqueta="Vista de avisos"
                    vistas={[
                        { value: 'PENDIENTES', label: 'Pendientes', cantidad: pendientes.length },
                        { value: 'PROXIMOS', label: 'Próximos', cantidad: proximos.length },
                        { value: 'RESUELTOS', label: 'Resueltos', cantidad: resueltos.length },
                    ]}
                    actual={vista}
                    onChange={setVista}
                />
                {vista === 'PENDIENTES' && (
                    <BotoneraVistas
                        etiqueta="Tipo de aviso"
                        vistas={TIPOS.map((t) => ({ ...t, cantidad: delTipo(t.value).length }))}
                        actual={tipo}
                        onChange={setTipo}
                    />
                )}
            </div>

            {vista === 'PENDIENTES' && (
                <Lista vacio="No hay asuntos pendientes.">
                    {delTipo(tipo).map((aviso) => {
                        if (aviso.tipo === 'COBRO') {
                            return <FilaCobro key={aviso.clave} aviso={aviso} clientes={clientes} />;
                        }
                        if (aviso.tipo === 'PAGO') return <FilaPago key={aviso.clave} aviso={aviso} />;
                        return <FilaSaldo key={aviso.clave} aviso={aviso} />;
                    })}
                </Lista>
            )}
            {vista === 'PROXIMOS' && (
                <>
                    <p className="text-xs text-muted-foreground">
                        Pagos manuales de hoy y los próximos {DIAS_PROXIMOS_PAGOS} días. No suman al contador.
                    </p>
                    <Lista vacio="No hay pagos manuales próximos.">
                        {proximos.map((aviso) => (
                            <FilaPago key={aviso.clave} aviso={aviso} />
                        ))}
                    </Lista>
                </>
            )}
            {vista === 'RESUELTOS' && (
                <>
                    <p className="text-xs text-muted-foreground">Los últimos que se resolvieron. No suman al contador.</p>
                    <Lista vacio="Todavía no se resolvió ningún aviso.">
                        {resueltos.map((a) => (
                            <Fila
                                key={a.id}
                                etiqueta="Resuelto"
                                estilo="verde"
                                titulo={a.titulo}
                                detalle={`${a.detalle} · Desde el ${fechaYHora(a.abiertoAt)} hasta el ${fechaYHora(a.resueltoAt)}`}
                            />
                        ))}
                    </Lista>
                </>
            )}
        </div>
    );
}
