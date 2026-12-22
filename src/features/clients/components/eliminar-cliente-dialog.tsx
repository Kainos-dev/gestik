// src/features/clients/components/eliminar-cliente-dialog.tsx
'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ORIGEN_FONDOS_LABELS } from '@/lib/constants';
import { formatCurrency } from '@/lib/moneda';
import { eliminarCliente, obtenerResumenEliminacion, obtenerResumenRestauracion, restaurarCliente } from '../actions-eliminacion';
import type { ResumenEliminacion, ResumenRestauracion, MontoPorMoneda } from '../eliminacion';
import type { Cliente } from '../types';

const texto = (montos: MontoPorMoneda[]) =>
    montos.length === 0 ? 'Nada' : montos.map((m) => formatCurrency(m.monto, m.moneda)).join(' + ');

export function EliminarClienteDialog({ cliente }: { cliente: Cliente }) {
    const router = useRouter();
    const [open, setOpen] = useState(false);
    const [resumen, setResumen] = useState<ResumenEliminacion | null>(null);
    const [cargando, setCargando] = useState(false);
    const [motivo, setMotivo] = useState('');
    // Paso 2: sólo si hay ingresos reales registrados.
    const [paso, setPaso] = useState<1 | 2>(1);
    const [isPending, startTransition] = useTransition();

    async function abrir(abierto: boolean) {
        setOpen(abierto);
        if (!abierto) return;
        setPaso(1);
        setMotivo('');
        setResumen(null);
        setCargando(true);
        try {
            setResumen(await obtenerResumenEliminacion(cliente.id));
        } catch (error) {
            console.error(error);
            toast.error('No se pudo calcular el impacto');
            setOpen(false);
        } finally {
            setCargando(false);
        }
    }

    const hayCobros = (resumen?.cobros.cantidad ?? 0) > 0;

    function confirmar() {
        if (hayCobros && paso === 1) {
            setPaso(2);
            return;
        }
        startTransition(async () => {
            try {
                const resultado = await eliminarCliente(cliente.id, motivo, paso === 2);
                if (!resultado.ok) {
                    toast.error(resultado.error);
                    return;
                }
                toast.success('Cliente eliminado. Se puede restaurar desde «Clientes Eliminados».');
                setOpen(false);
                router.refresh();
            } catch (error) {
                console.error(error);
                toast.error('Ocurrió un error al eliminar el cliente');
            }
        });
    }

    return (
        <Dialog open={open} onOpenChange={abrir}>
            <DialogTrigger
                render={
                    <Button variant="ghost" size="icon" aria-label="Eliminar cliente" title="Eliminar cliente">
                        <Trash2 className="h-4 w-4 text-destructive" />
                    </Button>
                }
            />
            <DialogContent className="max-h-[90dvh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>{paso === 1 ? 'Eliminar Cliente' : 'Confirmá Otra Vez'}</DialogTitle>
                    <DialogDescription>
                        {cliente.nombre}. No se borra nada: se puede restaurar después.
                    </DialogDescription>
                </DialogHeader>

                {cargando && <p className="text-sm text-muted-foreground">Calculando el impacto...</p>}

                {resumen && paso === 1 && (
                    <div className="space-y-3 text-sm">
                        <ul className="space-y-1.5 rounded-md border p-3">
                            <li>
                                <span className="font-medium">Servicios ({resumen.servicios.length}):</span>{' '}
                                {resumen.servicios.length === 0
                                    ? 'ninguno'
                                    : resumen.servicios.map((s) => `${s.nombre} (${formatCurrency(s.precio, s.moneda)})`).join(', ')}
                            </li>
                            <li>
                                <span className="font-medium">Cargos pendientes:</span> {resumen.cargos.pendientes}{' '}
                                {resumen.cargos.pendientes === 1 ? 'servicio con deuda' : 'servicios con deuda'} ·{' '}
                                {texto(resumen.cargos.pendienteMonto)}
                            </li>
                            <li>
                                <span className="font-medium">Cargos cobrados:</span> {texto(resumen.cargos.cobradoMonto)} de{' '}
                                {texto(resumen.cargos.facturadoMonto)} facturados
                            </li>
                            <li>
                                <span className="font-medium">Ingresos registrados:</span> {resumen.cobros.cantidad}
                                {resumen.cobros.porCuenta.map((c) => (
                                    <span key={`${c.cuenta}-${c.moneda}`} className="block pl-3 text-muted-foreground">
                                        {ORIGEN_FONDOS_LABELS[c.cuenta] ?? c.cuenta}: se descuentan{' '}
                                        {formatCurrency(c.monto, c.moneda)}
                                    </span>
                                ))}
                            </li>
                            <li>
                                <span className="font-medium">Proyección mensual que se quita:</span>{' '}
                                {texto(resumen.proyeccionMensual)}
                            </li>
                            <li>
                                <span className="font-medium">Avisos que desaparecen:</span> hasta {resumen.avisos} (cobros
                                pendientes y próximos de este cliente)
                            </li>
                        </ul>
                        <p className="text-muted-foreground">
                            El cliente, sus servicios, cargos e ingresos dejan de aparecer y de contar en Gestión General,
                            Balance Mensual y Avisos, y el cron no genera más cargos. Los registros de otros clientes no se
                            tocan.
                        </p>
                        <div className="space-y-1.5">
                            <Label htmlFor="motivo-eliminacion">Motivo (opcional)</Label>
                            <Textarea
                                id="motivo-eliminacion"
                                rows={2}
                                value={motivo}
                                onChange={(e) => setMotivo(e.target.value)}
                                placeholder="Ej: ahora es un ingreso extraordinario"
                            />
                        </div>
                    </div>
                )}

                {resumen && paso === 2 && (
                    <div className="space-y-3 text-sm">
                        <p className="rounded-md border border-red-300 bg-red-50 p-3 text-red-800">
                            Este cliente tiene {resumen.cobros.cantidad} {resumen.cobros.cantidad === 1 ? 'ingreso real' : 'ingresos reales'}{' '}
                            ya cobrados. Al eliminarlo, ese dinero deja de contarse en las cuentas que lo recibieron:
                        </p>
                        <ul className="space-y-1 rounded-md border p-3">
                            {resumen.cobros.porCuenta.map((c) => (
                                <li key={`${c.cuenta}-${c.moneda}`}>
                                    {ORIGEN_FONDOS_LABELS[c.cuenta] ?? c.cuenta}: −{formatCurrency(c.monto, c.moneda)}
                                </li>
                            ))}
                        </ul>
                        <p className="text-muted-foreground">
                            Si el dinero entró de verdad y sólo querés dejar de ver al cliente, convertí el servicio en un
                            ingreso extraordinario antes de eliminarlo: así los saldos no cambian.
                        </p>
                    </div>
                )}

                <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                    <Button variant="outline" onClick={() => (paso === 2 ? setPaso(1) : setOpen(false))} disabled={isPending}>
                        {paso === 2 ? 'Volver' : 'Cancelar'}
                    </Button>
                    <Button variant="destructive" onClick={confirmar} disabled={isPending || cargando || !resumen}>
                        {isPending
                            ? 'Eliminando...'
                            : hayCobros && paso === 1
                              ? 'Continuar'
                              : paso === 2
                                ? 'Sí, Eliminar y Descontar el Dinero'
                                : 'Eliminar Cliente'}
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );
}

export function RestaurarClienteButton({ clienteId }: { clienteId: string }) {
    const router = useRouter();
    const [open, setOpen] = useState(false);
    const [resumen, setResumen] = useState<ResumenRestauracion | null>(null);
    const [cargando, setCargando] = useState(false);
    const [isPending, startTransition] = useTransition();

    async function abrir(abierto: boolean) {
        setOpen(abierto);
        if (!abierto) return;
        setResumen(null);
        setCargando(true);
        try {
            setResumen(await obtenerResumenRestauracion(clienteId));
        } catch (error) {
            console.error(error);
            toast.error('No se pudo calcular el impacto');
            setOpen(false);
        } finally {
            setCargando(false);
        }
    }

    function confirmar() {
        startTransition(async () => {
            try {
                const resultado = await restaurarCliente(clienteId);
                if (!resultado.ok) {
                    toast.error(resultado.error);
                    return;
                }
                toast.success('Cliente restaurado con sus servicios, cargos e ingresos');
                setOpen(false);
                router.refresh();
            } catch (error) {
                console.error(error);
                toast.error('Ocurrió un error al restaurar el cliente');
            }
        });
    }

    return (
        <Dialog open={open} onOpenChange={abrir}>
            <DialogTrigger render={<Button variant="outline" size="sm">Restaurar</Button>} />
            <DialogContent className="max-h-[90dvh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>Restaurar Cliente</DialogTitle>
                    <DialogDescription>{resumen?.clienteNombre ?? ''}</DialogDescription>
                </DialogHeader>
                {cargando && <p className="text-sm text-muted-foreground">Calculando el impacto...</p>}
                {resumen && (
                    <div className="space-y-3 text-sm">
                        <ul className="space-y-1.5 rounded-md border p-3">
                            <li>
                                <span className="font-medium">Ingresos que vuelven a contar:</span> {resumen.cobros.cantidad}
                                {resumen.cobros.porCuenta.map((c) => (
                                    <span key={`${c.cuenta}-${c.moneda}`} className="block pl-3 text-muted-foreground">
                                        {ORIGEN_FONDOS_LABELS[c.cuenta] ?? c.cuenta}: se suman {formatCurrency(c.monto, c.moneda)}
                                    </span>
                                ))}
                            </li>
                            <li><span className="font-medium">Cargos que vuelven:</span> {resumen.cargosQueVuelven}</li>
                            <li>
                                <span className="font-medium">Servicios que retoman desde hoy:</span>{' '}
                                {resumen.serviciosQueReanudan.length === 0 ? 'ninguno' : resumen.serviciosQueReanudan.map((s) => s.nombre).join(', ')}
                            </li>
                            {resumen.serviciosQueSiguenInactivos.length > 0 && (
                                <li>
                                    <span className="font-medium">Siguen inactivos:</span>{' '}
                                    {resumen.serviciosQueSiguenInactivos.map((s) => `${s.nombre} (${s.motivo})`).join(', ')}
                                </li>
                            )}
                        </ul>
                        <p className="text-muted-foreground">
                            No se generan cargos por el tiempo que estuvo eliminado: cada servicio sigue su programación habitual desde hoy.
                        </p>
                    </div>
                )}
                <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                    <Button variant="outline" onClick={() => setOpen(false)} disabled={isPending}>Cancelar</Button>
                    <Button onClick={confirmar} disabled={isPending || cargando || !resumen}>{isPending ? 'Restaurando...' : 'Restaurar Cliente'}</Button>
                </div>
            </DialogContent>
        </Dialog>
    );
}
