// src/features/ingresos-extraordinarios/components/dialogos.tsx
'use client';

import { useState, useTransition, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Ban, CalendarDays, Pencil } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { StatusBadge } from '@/components/shared/status-badge';
import { ORIGEN_FONDOS_LABELS } from '@/lib/constants';
import { formatCurrency } from '@/lib/moneda';
import { formatDate } from '@/lib/utils';
import { hoyEnArgentina } from '@/features/services/calendario';
import { MODALIDAD_INGRESO_LABELS, CATEGORIA_INGRESO_LABELS } from '../schema';
import { anularCobroExtraordinario, anularIngresoExtraordinario, type Resultado } from '../actions';
import type { CobroExtraordinario, EstadoIngresoExtraordinario, IngresoExtraordinario } from '../types';
import { CobroForm } from './cobro-form';
import { IngresoForm } from './ingreso-form';

export function estadoParaBadge(estado: EstadoIngresoExtraordinario): string {
    return estado === 'SALDADO' ? 'SALDADA' : estado;
}

export function NuevoIngresoDialog() {
    const [open, setOpen] = useState(false);
    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger render={<Button>+ Nuevo Ingreso Extraordinario</Button>} />
            <DialogContent className="max-h-[90vh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>Nuevo Ingreso Extraordinario</DialogTitle>
                    <DialogDescription>Dinero que nos deben personas que no son clientes ni tienen un servicio.</DialogDescription>
                </DialogHeader>
                {open && <IngresoForm onSuccess={() => setOpen(false)} />}
            </DialogContent>
        </Dialog>
    );
}

export function EditarIngresoDialog({ ingreso }: { ingreso: IngresoExtraordinario }) {
    const [open, setOpen] = useState(false);
    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger render={<Button variant="ghost" size="icon" aria-label="Editar ingreso extraordinario" title="Editar"><Pencil className="h-4 w-4" /></Button>} />
            <DialogContent className="max-h-[90vh] overflow-y-auto">
                <DialogHeader><DialogTitle>Editar Ingreso Extraordinario</DialogTitle></DialogHeader>
                {open && <IngresoForm ingreso={ingreso} onSuccess={() => setOpen(false)} />}
            </DialogContent>
        </Dialog>
    );
}

export function RegistrarCobroDialog({ ingreso, trigger }: { ingreso: IngresoExtraordinario; trigger?: ReactNode }) {
    const [open, setOpen] = useState(false);
    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger render={(trigger as React.ReactElement) ?? <Button variant="outline" size="sm">Registrar cobro</Button>} />
            <DialogContent className="max-h-[90vh] overflow-y-auto">
                <DialogHeader><DialogTitle>Registrar Cobro</DialogTitle></DialogHeader>
                {open && <CobroForm ingreso={ingreso} onSuccess={() => setOpen(false)} />}
            </DialogContent>
        </Dialog>
    );
}

export function EditarCobroDialog({ ingreso, cobro }: { ingreso: IngresoExtraordinario; cobro: CobroExtraordinario }) {
    const [open, setOpen] = useState(false);
    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger render={<Button variant="ghost" size="icon" aria-label="Editar cobro" title="Editar cobro"><Pencil className="h-4 w-4" /></Button>} />
            <DialogContent className="max-h-[90vh] overflow-y-auto">
                <DialogHeader><DialogTitle>Editar Cobro</DialogTitle></DialogHeader>
                {open && <CobroForm ingreso={ingreso} cobro={cobro} onSuccess={() => setOpen(false)} />}
            </DialogContent>
        </Dialog>
    );
}

/** Confirmación con motivo obligatorio (para la auditoría) antes de anular algo. */
export function AnularConMotivoDialog({ titulo, descripcion, detalle, etiqueta, textoBoton, accion, exito }: {
    titulo: string;
    descripcion: string;
    detalle: string;
    etiqueta: string; // aria-label del ícono
    textoBoton: string;
    accion: (motivo: string) => Promise<Resultado>;
    exito: string;
}) {
    const router = useRouter();
    const [open, setOpen] = useState(false);
    const [motivo, setMotivo] = useState('');
    const [isPending, startTransition] = useTransition();
    const valido = motivo.trim().length >= 3;

    function confirmar() {
        startTransition(async () => {
            try {
                const resultado = await accion(motivo);
                if (!resultado.ok) {
                    toast.error(resultado.error);
                    return;
                }
                toast.success(exito);
                setOpen(false);
                router.refresh();
            } catch (error) {
                toast.error('Ocurrió un error al anular');
                console.error(error);
            }
        });
    }

    return (
        <Dialog open={open} onOpenChange={(abierto) => { if (abierto) setMotivo(''); setOpen(abierto); }}>
            <DialogTrigger render={<Button variant="ghost" size="icon" aria-label={etiqueta} title={etiqueta}><Ban className="h-4 w-4 text-destructive" /></Button>} />
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{titulo}</DialogTitle>
                    <DialogDescription>{detalle}</DialogDescription>
                </DialogHeader>
                <p className="text-sm text-muted-foreground">{descripcion}</p>
                <div className="space-y-1.5">
                    <Label htmlFor="motivo-anulacion">Motivo *</Label>
                    <Textarea id="motivo-anulacion" rows={2} value={motivo} onChange={(e) => setMotivo(e.target.value)} placeholder="Ej: cargado por error" />
                </div>
                <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                    <Button variant="outline" onClick={() => setOpen(false)} disabled={isPending}>Cancelar</Button>
                    <Button variant="destructive" onClick={confirmar} disabled={isPending || !valido}>{isPending ? 'Anulando...' : textoBoton}</Button>
                </div>
            </DialogContent>
        </Dialog>
    );
}

export function AnularIngresoDialog({ ingreso }: { ingreso: IngresoExtraordinario }) {
    return (
        <AnularConMotivoDialog
            titulo="¿Anular este ingreso extraordinario?"
            detalle={`${ingreso.persona} · ${ingreso.concepto} · ${formatCurrency(ingreso.montoTotal, ingreso.moneda)}`}
            descripcion="Deja de contar en Cargos, Balance Mensual, Avisos y Gestión. No se borra: queda en Anulados y se puede restaurar. Si ya tiene cobros, anulalos antes para revertir el dinero de las cuentas."
            etiqueta="Anular ingreso extraordinario"
            textoBoton="Anular ingreso"
            accion={(motivo) => anularIngresoExtraordinario(ingreso.id, motivo)}
            exito="Ingreso extraordinario anulado. Lo podés restaurar desde Anulados."
        />
    );
}

export function AnularCobroDialog({ ingreso, cobro }: { ingreso: IngresoExtraordinario; cobro: CobroExtraordinario }) {
    return (
        <AnularConMotivoDialog
            titulo="¿Anular este cobro?"
            detalle={`${ingreso.persona} · ${formatCurrency(cobro.monto, cobro.moneda)} · ${formatDate(cobro.fecha)}`}
            descripcion={`Se revierte el dinero acreditado en ${ORIGEN_FONDOS_LABELS[cobro.cuentaDestino]}, y el saldo y las cuotas del ingreso vuelven a quedar pendientes. No se borra: queda en Ingresos Recibidos → Anulados y se puede restaurar.`}
            etiqueta="Anular cobro"
            textoBoton="Anular cobro"
            accion={(motivo) => anularCobroExtraordinario(cobro.id, motivo)}
            exito="Cobro anulado. Lo podés restaurar desde Ingresos Recibidos → Anulados."
        />
    );
}

/** Historial de cobros y calendario completo de cuotas de un ingreso. */
export function HistorialIngresoDialog({ ingreso }: { ingreso: IngresoExtraordinario }) {
    const anulado = ingreso.estado === 'ANULADO';
    const hoy = hoyEnArgentina();
    return (
        <Dialog>
            <DialogTrigger render={<Button variant="ghost" size="icon" aria-label="Ver historial y calendario" title="Historial y calendario"><CalendarDays className="h-4 w-4" /></Button>} />
            <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>{ingreso.persona} · {ingreso.concepto}</DialogTitle>
                    <DialogDescription>
                        {CATEGORIA_INGRESO_LABELS[ingreso.categoria]} · {MODALIDAD_INGRESO_LABELS[ingreso.modalidad]} · Total {formatCurrency(ingreso.montoTotal, ingreso.moneda)}
                        {' '}· Cobrado {formatCurrency(ingreso.cobrado, ingreso.moneda)} · Restante {formatCurrency(ingreso.restante, ingreso.moneda)}
                    </DialogDescription>
                </DialogHeader>

                {ingreso.cuotas.length > 0 && (
                    <section className="space-y-2">
                        <h3 className="text-sm font-medium">
                            {ingreso.modalidad === 'CUOTAS' ? `Calendario de Cuotas (${ingreso.cuotasCobradas} de ${ingreso.cuotasTotales} cobradas)` : 'Vencimiento'}
                        </h3>
                        <div className="overflow-x-auto">
                            <table className="w-full text-sm">
                                <thead>
                                    <tr className="border-b text-left text-muted-foreground">
                                        <th className="pb-2 font-medium">{ingreso.modalidad === 'CUOTAS' ? 'Cuota' : '#'}</th>
                                        <th className="pb-2 font-medium">Vence</th>
                                        <th className="pb-2 text-right font-medium">Importe</th>
                                        <th className="pb-2 text-right font-medium">Cobrado</th>
                                        <th className="pb-2 text-right font-medium">Restante</th>
                                        <th className="pb-2 pl-3 font-medium">Estado</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {ingreso.cuotas.map((c) => {
                                        const estado = c.restante === 0 ? 'PAGADO' : c.fecha < hoy ? 'VENCIDO' : c.cubierto > 0 ? 'PARCIAL' : 'PENDIENTE';
                                        return (
                                            <tr key={c.id} className="border-b last:border-0">
                                                <td className="py-1.5">{c.numero}{ingreso.modalidad === 'CUOTAS' ? ` / ${ingreso.cuotasTotales}` : ''}</td>
                                                <td className="py-1.5">{formatDate(c.fecha)}</td>
                                                <td className="py-1.5 text-right tabular-nums">{formatCurrency(c.monto, ingreso.moneda)}</td>
                                                <td className="py-1.5 text-right tabular-nums">{formatCurrency(c.cubierto, ingreso.moneda)}</td>
                                                <td className="py-1.5 text-right tabular-nums">{formatCurrency(c.restante, ingreso.moneda)}</td>
                                                <td className="py-1.5 pl-3"><StatusBadge value={estado} /></td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                        <p className="text-xs text-muted-foreground">
                            Los cobros se aplican de la cuota más vieja a la más nueva: uno parcial deja la cuota a medias y uno anticipado cubre las que siguen.
                        </p>
                    </section>
                )}

                <section className="space-y-2">
                    <h3 className="text-sm font-medium">Cobros Registrados</h3>
                    {ingreso.cobros.length === 0 ? (
                        <p className="text-sm text-muted-foreground">Todavía no se registró ningún cobro.</p>
                    ) : (
                        <ul className="divide-y text-sm">
                            {ingreso.cobros.map((c) => (
                                <li key={c.id} className="flex items-center gap-2 py-2">
                                    <div className="min-w-0 flex-1">
                                        <p className="font-medium tabular-nums">{formatCurrency(c.monto, c.moneda)}{c.montoRecibido !== null && c.monedaRecibida && <span className="ml-1 text-xs font-normal text-muted-foreground">(recibido {formatCurrency(c.montoRecibido, c.monedaRecibida)}{c.tipoCambio ? ` a ${formatCurrency(c.tipoCambio, 'ARS')}` : ''})</span>}</p>
                                        <p className="text-xs text-muted-foreground">
                                            {formatDate(c.fecha)} · {ORIGEN_FONDOS_LABELS[c.cuentaDestino]}{c.notas ? ` · ${c.notas}` : ''}
                                            {c.pagoOrigenId ? ' · pasado desde un servicio' : ''}
                                        </p>
                                    </div>
                                    {!anulado && (
                                        <>
                                            <EditarCobroDialog ingreso={ingreso} cobro={c} />
                                            <AnularCobroDialog ingreso={ingreso} cobro={c} />
                                        </>
                                    )}
                                </li>
                            ))}
                        </ul>
                    )}
                </section>
                {anulado && ingreso.anuladoMotivo && <p className="text-sm text-muted-foreground">Anulado: {ingreso.anuladoMotivo}</p>}
            </DialogContent>
        </Dialog>
    );
}
