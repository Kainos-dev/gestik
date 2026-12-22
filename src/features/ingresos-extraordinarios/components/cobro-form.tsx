// src/features/ingresos-extraordinarios/components/cobro-form.tsx
'use client';

import { useEffect, useState, useTransition } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { DatePicker } from '@/components/shared/date-picker';
import { ImporteInterpretado } from '@/components/shared/importe-interpretado';
import { Opcionales } from '@/components/shared/opcionales';
import { crearCandado } from '@/lib/candado';
import { obtenerCotizacionBlue } from '@/lib/cotizacion-dolar-actions';
import { confirmarSi } from '@/lib/confirmar';
import { ORIGEN_FONDOS_LABELS } from '@/lib/constants';
import { importeOnull } from '@/lib/importe';
import { formatCurrency, type Moneda } from '@/lib/moneda';
import { dateToSqlDateString } from '@/lib/utils';
import { ORIGENES_FONDOS, esCuentaSoloPesos } from '@/features/gastos/schema';
import { hoyEnArgentina } from '@/features/services/calendario';
import { CobroExtraordinarioSchema, type CobroExtraordinarioInput } from '../schema';
import { equivalenteEnMonedaDelIngreso } from '../services';
import { editarCobroExtraordinario, registrarCobroExtraordinario } from '../actions';
import type { CobroExtraordinario } from '../types';

export interface IngresoParaCobrar {
    id: string;
    persona: string;
    concepto: string;
    moneda: Moneda;
    restante: number; // lo que falta cobrar del ingreso
}

const aFecha = (iso: string | undefined) => (iso ? new Date(`${iso}T00:00:00Z`) : undefined);

export function CobroForm({
    ingreso,
    cobro,
    compacto,
    onSuccess,
}: {
    ingreso: IngresoParaCobrar;
    cobro?: CobroExtraordinario; // si viene, se edita
    compacto?: boolean; // Panel Móvil: confirma antes de guardar y pliega lo opcional
    onSuccess?: () => void;
}) {
    const router = useRouter();
    const [candado] = useState(crearCandado);
    const [isPending, startTransition] = useTransition();
    // Al editar, el importe del cobro vuelve a estar disponible para él mismo.
    const disponible = Math.round((ingreso.restante + (cobro?.monto ?? 0)) * 100) / 100;
    // Un ingreso en dólares también se puede cobrar en pesos (blue venta del día, como los servicios).
    // Al editar un cobro no: los cobros en otra moneda se anulan y se vuelven a registrar.
    const puedeEnPesos = ingreso.moneda === 'USD' && !cobro;

    const { register, handleSubmit, control, setValue, watch, formState: { errors } } = useForm<CobroExtraordinarioInput>({
        resolver: zodResolver(CobroExtraordinarioSchema),
        defaultValues: {
            ingresoId: ingreso.id,
            monto: cobro ? String(cobro.monto).replace('.', ',') : '', // vacío por defecto
            fecha: cobro?.fecha ?? hoyEnArgentina(),
            cuentaDestino: cobro?.cuentaDestino ?? 'CUENTA',
            monedaPago: ingreso.moneda,
            notas: cobro?.notas ?? '',
        },
    });
    const monto = watch('monto');
    const cuentaDestino = watch('cuentaDestino');
    const importe = importeOnull(monto);
    const fecha = watch('fecha');
    const monedaPago = (watch('monedaPago') ?? ingreso.moneda) as Moneda;
    const enPesos = puedeEnPesos && monedaPago === 'ARS';
    const cuentas = ORIGENES_FONDOS.filter((c) => monedaPago === 'ARS' || !esCuentaSoloPesos(c));

    // Cotización que se va a aplicar (informativa: el servidor la vuelve a resolver).
    const [cotizacion, setCotizacion] = useState<{ venta: number; fecha: string } | { error: string } | null>(null);
    useEffect(() => {
        if (!enPesos) return;
        let vigente = true;
        obtenerCotizacionBlue(fecha).then((r) => {
            if (vigente) setCotizacion(r.ok ? { venta: r.venta, fecha: r.fecha } : { error: r.error });
        });
        return () => { vigente = false; };
    }, [enPesos, fecha]);
    const venta = enPesos && cotizacion && 'venta' in cotizacion ? cotizacion.venta : null;
    const equivalente = venta && importe ? equivalenteEnMonedaDelIngreso(importe, venta, disponible) : null;
    const completarEnPesos = venta ? Math.round(disponible * venta * 100) / 100 : null;

    function onSubmit(datos: CobroExtraordinarioInput) {
        if (!candado.tomar()) return;
        const texto = `¿Registrar un cobro de ${formatCurrency(importeOnull(datos.monto) ?? 0, monedaPago)} de ${ingreso.persona} en ${ORIGEN_FONDOS_LABELS[datos.cuentaDestino]}?`;
        if (!confirmarSi(compacto, texto)) return candado.soltar();
        startTransition(async () => {
            try {
                const resultado = cobro
                    ? await editarCobroExtraordinario(cobro.id, cobro.version, datos)
                    : await registrarCobroExtraordinario(datos);
                if (!resultado.ok) {
                    toast.error(resultado.error);
                    return;
                }
                toast.success(cobro ? 'Cobro actualizado' : 'Cobro registrado');
                router.refresh();
                onSuccess?.();
            } catch (error) {
                toast.error('Ocurrió un error al guardar el cobro');
                console.error(error);
            } finally {
                candado.soltar();
            }
        });
    }

    return (
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
            <div className="rounded-md border bg-muted/30 px-3 py-2 text-sm">
                <p className="font-medium">{ingreso.persona} · {ingreso.concepto}</p>
                <p className="text-muted-foreground">
                    {cobro ? 'Se puede corregir hasta' : 'Falta cobrar'}{' '}
                    <span className="font-medium text-foreground">{formatCurrency(disponible, ingreso.moneda)}</span>
                </p>
            </div>

            <div className="space-y-1.5">
                {puedeEnPesos && (
                    <div className="space-y-1.5">
                        <Label htmlFor="monedaPago">Moneda en la que se recibió</Label>
                        <Controller
                            name="monedaPago"
                            control={control}
                            render={({ field }) => (
                                <Select value={field.value ?? ingreso.moneda} onValueChange={(v) => { field.onChange(v); setValue('monto', ''); if (v === 'USD' && esCuentaSoloPesos(cuentaDestino)) setValue('cuentaDestino', 'CUENTA'); }}>
                                    <SelectTrigger id="monedaPago" className="w-full"><SelectValue /></SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="USD">Dólares (USD)</SelectItem>
                                        <SelectItem value="ARS">Pesos (ARS)</SelectItem>
                                    </SelectContent>
                                </Select>
                            )}
                        />
                    </div>
                )}
                <Label htmlFor="monto">Importe cobrado ({monedaPago}) *</Label>
                <Button type="button" variant="outline" size="sm" disabled={disponible <= 0 || (enPesos && completarEnPesos === null)}
                    onClick={() => setValue('monto', String(enPesos ? completarEnPesos : disponible).replace('.', ','), { shouldValidate: true, shouldDirty: true })}>
                    Completar Total Pendiente ({monedaPago})
                </Button>
                <Input id="monto" type="text" inputMode="decimal" autoComplete="off" {...register('monto')} />
                <ImporteInterpretado valor={monto} moneda={monedaPago} />
                {enPesos && cotizacion && 'error' in cotizacion && <p className="text-sm text-red-600">{cotizacion.error}</p>}
                {enPesos && venta && (
                    <p className="text-xs text-muted-foreground">
                        Dólar blue venta {formatCurrency(venta, 'ARS')} del {fecha.split('-').reverse().join('/')}
                        {equivalente !== null && <> · cubre <span className="font-medium text-foreground">{formatCurrency(equivalente, ingreso.moneda)}</span>, quedan {formatCurrency(Math.max(0, Math.round((disponible - equivalente) * 100) / 100), ingreso.moneda)}</>}
                    </p>
                )}
                {!enPesos && importe !== null && importe > disponible && (
                    <p className="text-sm text-red-600">Supera lo que falta cobrar ({formatCurrency(disponible, ingreso.moneda)}).</p>
                )}
                {errors.monto && <p className="text-sm text-red-600">{errors.monto.message}</p>}
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                    <Label htmlFor="fecha">Fecha del cobro *</Label>
                    <Controller
                        name="fecha"
                        control={control}
                        render={({ field }) => (
                            <DatePicker id="fecha" value={aFecha(field.value)} onChange={(d) => field.onChange(dateToSqlDateString(d))} />
                        )}
                    />
                    {errors.fecha && <p className="text-sm text-red-600">{errors.fecha.message}</p>}
                </div>
                <div className="space-y-1.5">
                    <Label htmlFor="cuentaDestino">Cuenta de destino *</Label>
                    <Controller
                        name="cuentaDestino"
                        control={control}
                        render={({ field }) => (
                            <Select value={field.value} onValueChange={field.onChange}>
                                <SelectTrigger id="cuentaDestino" className="w-full">
                                    <SelectValue>{(value: string) => ORIGEN_FONDOS_LABELS[value] ?? value}</SelectValue>
                                </SelectTrigger>
                                <SelectContent>
                                    {cuentas.map((c) => <SelectItem key={c} value={c}>{ORIGEN_FONDOS_LABELS[c]}</SelectItem>)}
                                </SelectContent>
                            </Select>
                        )}
                    />
                    {cuentaDestino === 'ARQ' && (
                        <p className="text-xs text-muted-foreground">Entra en {monedaPago === 'USD' ? 'USDC' : 'pesos'}, sin ninguna conversión.</p>
                    )}
                </div>
            </div>

            <Opcionales plegados={compacto}>
                <div className="space-y-1.5">
                    <Label htmlFor="notas">Notas</Label>
                    <Textarea id="notas" rows={2} {...register('notas')} />
                </div>
            </Opcionales>

            <Button type="submit" disabled={isPending || disponible <= 0} className="w-full">
                {isPending ? 'Guardando...' : cobro ? 'Guardar cambios' : 'Registrar cobro'}
            </Button>
        </form>
    );
}
