'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { DatePicker } from '@/components/shared/date-picker';
import { ImporteInterpretado } from '@/components/shared/importe-interpretado';
import { Button } from '@/components/ui/button';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { hoyEnArgentina } from '@/features/services/calendario';
import { ORIGEN_FONDOS_LABELS } from '@/lib/constants';
import { formatCurrency } from '@/lib/moneda';
import { confirmarSi } from '@/lib/confirmar';
import { crearCandado } from '@/lib/candado';
import { importeOnull } from '@/lib/importe';
import { formatDate } from '@/lib/utils';
import { descartarVencimiento, registrarPagoManual } from '../actions';
import { ORIGENES_FONDOS, esCuentaSoloPesos } from '../schema';
import type { OrigenFondos, ResultadoGastoFijo } from '../types';
import type { PagoProgramado } from '../vencimientos';

interface PagoManualProps {
    gastoFijoId: string;
    nombre: string;
    cuotas: number | null;
    origenFondos: OrigenFondos; // la configurada; se puede cambiar al pagar
    pago: PagoProgramado;
}

/** Registra el pago de un vencimiento. Es el mismo en Gastos Fijos y en Avisos. */
export function PagoManualButton({
    variant = 'outline',
    ...props
}: PagoManualProps & { variant?: 'default' | 'outline' }) {
    const [open, setOpen] = useState(false);
    const { nombre, pago, cuotas } = props;
    const adelantado = pago.vencimiento > hoyEnArgentina();

    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger
                render={
                    <Button variant={variant} size="sm">
                        {adelantado ? 'Pagar antes' : 'Registrar pago'}
                    </Button>
                }
            />
            <DialogContent className="max-h-[95vh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>Registrar Pago</DialogTitle>
                    <DialogDescription>
                        {nombre}
                        {pago.numeroCuota && ` (cuota ${pago.numeroCuota} de ${cuotas})`}. Vencimiento:{' '}
                        {formatDate(pago.vencimiento)}, {formatCurrency(pago.monto, pago.moneda)}.
                    </DialogDescription>
                </DialogHeader>
                {/* Se desmonta al cerrar: cada vez arranca con los datos del vencimiento. */}
                <PagoManualForm {...props} onListo={() => setOpen(false)} />
            </DialogContent>
        </Dialog>
    );
}

export function PagoManualForm({
    gastoFijoId,
    origenFondos,
    pago,
    onListo,
    confirmar,
}: Omit<PagoManualProps, 'nombre' | 'cuotas'> & { onListo: () => void; confirmar?: boolean }) {
    const router = useRouter();
    const [isPending, startTransition] = useTransition();
    const [candado] = useState(crearCandado); // contra el doble toque
    const hoy = hoyEnArgentina();
    const [monto, setMonto] = useState('');
    const [fecha, setFecha] = useState(new Date(`${hoy}T00:00:00Z`));
    const [cuenta, setCuenta] = useState<OrigenFondos>(origenFondos);
    const [descartando, setDescartando] = useState(false);
    const [motivo, setMotivo] = useState('');
    // Una cuota es un compromiso, y lo que todavía no venció se evita desactivando el gasto fijo.
    const sePuedeDescartar = pago.numeroCuota === null && pago.vencimiento <= hoy;

    function ejecutar(accion: () => Promise<ResultadoGastoFijo>, mensaje: string) {
        if (!candado.tomar()) return;
        startTransition(async () => {
            try {
                const resultado = await accion();
                if (!resultado.ok) {
                    toast.error(resultado.error, { duration: 10000 });
                    router.refresh(); // puede haberlo resuelto otra persona
                    return;
                }
                toast.success(mensaje);
                router.refresh();
                onListo();
            } catch (error) {
                toast.error('Ocurrió un error. Revisá si el pago quedó registrado antes de volver a intentar.');
                console.error(error);
            } finally {
                candado.soltar();
            }
        });
    }

    if (descartando) {
        return (
            <div className="space-y-4">
                <div className="space-y-1.5">
                    <Label htmlFor="motivoDescarte">¿Por qué no hay que pagarlo? *</Label>
                    <Textarea id="motivoDescarte" rows={3} value={motivo} onChange={(e) => setMotivo(e.target.value)} />
                    <p className="text-xs text-muted-foreground">
                        Deja de estar pendiente y no se vuelve a generar. No mueve plata, y queda en el historial
                        interno. No se puede deshacer desde Gestik.
                    </p>
                </div>
                <div className="flex gap-2">
                    <Button variant="outline" className="flex-1" disabled={isPending} onClick={() => setDescartando(false)}>
                        Volver
                    </Button>
                    <Button
                        variant="destructive"
                        className="flex-1"
                        disabled={isPending || motivo.trim().length < 3}
                        onClick={() =>
                            ejecutar(
                                () => descartarVencimiento(gastoFijoId, pago.vencimiento, motivo),
                                'Vencimiento descartado'
                            )
                        }
                    >
                        {isPending ? 'Guardando...' : 'Descartar vencimiento'}
                    </Button>
                </div>
            </div>
        );
    }

    return (
        <form
            className="space-y-4"
            onSubmit={(e) => {
                e.preventDefault();
                if (isPending || candado.ocupado()) return;
                const importe = formatCurrency(importeOnull(monto) ?? 0, pago.moneda);
                if (!confirmarSi(confirmar, `¿Registrar el pago de ${importe} desde ${ORIGEN_FONDOS_LABELS[cuenta]}?`)) return;
                ejecutar(
                    () =>
                        registrarPagoManual({
                            gastoFijoId,
                            vencimiento: pago.vencimiento,
                            fecha,
                            monto,
                            origenFondos: cuenta,
                        }),
                    'Pago registrado'
                );
            }}
        >
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                    <Label htmlFor="montoPago">Monto pagado ({pago.moneda}) *</Label>
                    <Button type="button" variant="outline" size="sm" onClick={() => setMonto(String(pago.monto).replace('.', ','))}>
                        Completar Total Pendiente
                    </Button>
                    <Input
                        id="montoPago"
                        type="text"
                        inputMode="decimal"
                        autoComplete="off"
                        required
                        value={monto}
                        onChange={(e) => setMonto(e.target.value)}
                    />
                    <ImporteInterpretado valor={monto} moneda={pago.moneda} />
                </div>
                <div className="space-y-1.5">
                    <Label htmlFor="fechaPago">Fecha del pago *</Label>
                    <DatePicker id="fechaPago" value={fecha} onChange={setFecha} />
                </div>
            </div>
            <div className="space-y-1.5">
                <Label htmlFor="cuentaPago">Cuenta de pago *</Label>
                <Select value={cuenta} onValueChange={(valor) => valor && setCuenta(valor as OrigenFondos)}>
                    <SelectTrigger id="cuentaPago" className="w-full">
                        <SelectValue>{(valor: string) => ORIGEN_FONDOS_LABELS[valor]}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                        {ORIGENES_FONDOS.filter((o) => !esCuentaSoloPesos(o) || pago.moneda === 'ARS').map((origen) => (
                            <SelectItem key={origen} value={origen}>
                                {ORIGEN_FONDOS_LABELS[origen]}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                    Al registrarlo se descuenta{' '}
                    {cuenta === 'ARQ' && pago.moneda === 'USD'
                        ? 'de ARQ: primero los USDC (regla provisional de Gestik, sin confirmar con ARQ) y, por lo que falte, pesos al dólar cripto venta (estimado)'
                        : `de ${ORIGEN_FONDOS_LABELS[cuenta]}`}
                    . Un pago cierra todo el vencimiento, aunque el monto sea distinto.
                </p>
            </div>
            <Button type="submit" className="w-full" disabled={isPending}>
                {isPending ? 'Guardando...' : 'Registrar pago'}
            </Button>
            {sePuedeDescartar && (
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="w-full text-muted-foreground"
                    disabled={isPending}
                    onClick={() => setDescartando(true)}
                >
                    No hay que pagarlo
                </Button>
            )}
        </form>
    );
}
