// src/features/ingresos-extraordinarios/components/ingreso-form.tsx
'use client';

import { useState, useTransition } from 'react';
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
import { importeOnull } from '@/lib/importe';
import { MONEDAS, formatCurrency } from '@/lib/moneda';
import { dateToSqlDateString, formatDate } from '@/lib/utils';
import {
    CATEGORIAS_INGRESO_EXTRAORDINARIO,
    CATEGORIA_INGRESO_LABELS,
    IngresoExtraordinarioSchema,
    MAX_CUOTAS,
    MIN_CUOTAS,
    MODALIDADES_INGRESO,
    MODALIDAD_INGRESO_LABELS,
    type IngresoExtraordinarioInput,
} from '../schema';
import { crearIngresoExtraordinario, editarIngresoExtraordinario } from '../actions';
import { calcularCalendario } from '../services';
import type { IngresoExtraordinario } from '../types';

const aFecha = (iso: string | undefined) => (iso ? new Date(`${iso}T00:00:00Z`) : undefined);

// Qué se cobraría con lo que se cargó hasta ahora: importe de cada cuota y fecha de la última.
function vistaPreviaDelCalendario(datos: IngresoExtraordinarioInput) {
    const total = importeOnull(datos.montoTotal);
    const cuotas = Number(datos.cuotas);
    const primera = datos.fechaPrimeraCuota as string | undefined;
    if (datos.modalidad !== 'CUOTAS' || !total || !primera || !Number.isInteger(cuotas) || cuotas < MIN_CUOTAS || cuotas > MAX_CUOTAS) {
        return null;
    }
    try {
        return calcularCalendario('CUOTAS', total, { cuotas, fechaPrimeraCuota: primera });
    } catch {
        return null;
    }
}

export function IngresoForm({
    ingreso,
    onSuccess,
}: {
    ingreso?: IngresoExtraordinario; // si viene, se edita
    onSuccess?: () => void;
}) {
    const router = useRouter();
    const [candado] = useState(crearCandado);
    const [isPending, startTransition] = useTransition();
    const esEdicion = Boolean(ingreso);
    const conCobros = (ingreso?.cobros.length ?? 0) > 0;

    const { register, handleSubmit, control, watch, formState: { errors } } = useForm<IngresoExtraordinarioInput>({
        resolver: zodResolver(IngresoExtraordinarioSchema),
        defaultValues: {
            persona: ingreso?.persona ?? '',
            concepto: ingreso?.concepto ?? '',
            categoria: ingreso?.categoria,
            montoTotal: ingreso ? String(ingreso.montoTotal).replace('.', ',') : '',
            moneda: ingreso?.moneda ?? 'ARS',
            modalidad: ingreso?.modalidad,
            fechaVencimiento: ingreso?.modalidad === 'PAGO_UNICO' ? ingreso.cuotas[0]?.fecha : '',
            cuotas: ingreso?.modalidad === 'CUOTAS' ? ingreso.cuotas.length : '',
            fechaPrimeraCuota: ingreso?.modalidad === 'CUOTAS' ? ingreso.cuotas[0]?.fecha : '',
            notas: ingreso?.notas ?? '',
        },
    });
    const datos = watch();
    const moneda = datos.moneda ?? 'ARS';
    const vistaPrevia = vistaPreviaDelCalendario(datos);

    // Con cobros registrados la estructura queda fija (lo valida también el servidor).
    const bloqueaEstructura = conCobros;
    const bloqueaImporte = conCobros && ingreso?.modalidad !== 'SIN_VENCIMIENTO';
    const bloqueaFechaVencimiento = conCobros && ingreso?.modalidad !== 'PAGO_UNICO';

    function onSubmit(datosForm: IngresoExtraordinarioInput) {
        if (!candado.tomar()) return;
        startTransition(async () => {
            try {
                const resultado = ingreso
                    ? await editarIngresoExtraordinario(ingreso.id, ingreso.version, datosForm)
                    : await crearIngresoExtraordinario(datosForm);
                if (!resultado.ok) {
                    toast.error(resultado.error);
                    return;
                }
                toast.success(esEdicion ? 'Ingreso extraordinario actualizado' : 'Ingreso extraordinario registrado. No se acreditó dinero: cargá los cobros cuando lo recibas.');
                router.refresh();
                onSuccess?.();
            } catch (error) {
                toast.error('Ocurrió un error al guardar el ingreso extraordinario');
                console.error(error);
            } finally {
                candado.soltar();
            }
        });
    }

    return (
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
            <div className="space-y-1.5">
                <Label htmlFor="persona">Persona o entidad que nos debe *</Label>
                <Input id="persona" autoComplete="off" placeholder="Ej: Juan Pérez" {...register('persona')} />
                {errors.persona && <p className="text-sm text-red-600">{errors.persona.message}</p>}
            </div>

            <div className="space-y-1.5">
                <Label htmlFor="concepto">Concepto *</Label>
                <Input id="concepto" autoComplete="off" placeholder="Ej: Venta de computadora" {...register('concepto')} />
                {errors.concepto && <p className="text-sm text-red-600">{errors.concepto.message}</p>}
            </div>

            <div className="space-y-1.5">
                <Label htmlFor="categoria">Categoría *</Label>
                <Controller
                    name="categoria"
                    control={control}
                    render={({ field }) => (
                        <Select value={field.value ?? ''} onValueChange={field.onChange}>
                            <SelectTrigger id="categoria" className="w-full">
                                <SelectValue placeholder="Elegir categoría">
                                    {(value: string) => CATEGORIA_INGRESO_LABELS[value as keyof typeof CATEGORIA_INGRESO_LABELS] ?? 'Elegir categoría'}
                                </SelectValue>
                            </SelectTrigger>
                            <SelectContent>
                                {CATEGORIAS_INGRESO_EXTRAORDINARIO.map((c) => (
                                    <SelectItem key={c} value={c}>{CATEGORIA_INGRESO_LABELS[c]}</SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    )}
                />
                {errors.categoria && <p className="text-sm text-red-600">{errors.categoria.message}</p>}
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                    <Label htmlFor="montoTotal">Importe total *</Label>
                    <div className="flex gap-2">
                        <Input id="montoTotal" type="text" inputMode="decimal" autoComplete="off" className="flex-1"
                            disabled={bloqueaImporte} {...register('montoTotal')} />
                        <Controller
                            name="moneda"
                            control={control}
                            render={({ field }) => (
                                <Select value={field.value} onValueChange={field.onChange} disabled={bloqueaEstructura}>
                                    <SelectTrigger id="moneda" className="w-24"><SelectValue /></SelectTrigger>
                                    <SelectContent>
                                        {MONEDAS.map((m) => <SelectItem key={m} value={m}>{m}</SelectItem>)}
                                    </SelectContent>
                                </Select>
                            )}
                        />
                    </div>
                    <ImporteInterpretado valor={datos.montoTotal} moneda={moneda} />
                    {errors.montoTotal && <p className="text-sm text-red-600">{errors.montoTotal.message}</p>}
                </div>

                <div className="space-y-1.5">
                    <Label htmlFor="modalidad">Modalidad de devolución *</Label>
                    <Controller
                        name="modalidad"
                        control={control}
                        render={({ field }) => (
                            <Select value={field.value ?? ''} onValueChange={field.onChange} disabled={bloqueaEstructura}>
                                <SelectTrigger id="modalidad" className="w-full">
                                    <SelectValue placeholder="Elegir modalidad">
                                        {(value: string) => MODALIDAD_INGRESO_LABELS[value as keyof typeof MODALIDAD_INGRESO_LABELS] ?? 'Elegir modalidad'}
                                    </SelectValue>
                                </SelectTrigger>
                                <SelectContent>
                                    {MODALIDADES_INGRESO.map((m) => <SelectItem key={m} value={m}>{MODALIDAD_INGRESO_LABELS[m]}</SelectItem>)}
                                </SelectContent>
                            </Select>
                        )}
                    />
                    {errors.modalidad && <p className="text-sm text-red-600">{errors.modalidad.message}</p>}
                </div>
            </div>

            {conCobros && (
                <p className="text-xs text-muted-foreground">
                    Ya tiene cobros registrados: la moneda, la modalidad y el calendario quedan fijos. Para cambiarlos, anulá antes los cobros.
                </p>
            )}

            {datos.modalidad === 'SIN_VENCIMIENTO' && (
                <p className="rounded-md border bg-muted/30 px-3 py-2 text-sm text-muted-foreground">
                    Sin fecha límite: se puede devolver en partes y el saldo queda pendiente hasta completar el importe. No genera avisos de atraso ni entra en las proyecciones mensuales.
                </p>
            )}

            {datos.modalidad === 'PAGO_UNICO' && (
                <div className="space-y-1.5">
                    <Label htmlFor="fechaVencimiento">Fecha de vencimiento *</Label>
                    <Controller
                        name="fechaVencimiento"
                        control={control}
                        render={({ field }) => (
                            <DatePicker id="fechaVencimiento" value={aFecha(field.value as string | undefined)} className={bloqueaFechaVencimiento ? 'pointer-events-none opacity-60' : undefined}
                                onChange={(d) => field.onChange(dateToSqlDateString(d))} />
                        )}
                    />
                    {errors.fechaVencimiento && <p className="text-sm text-red-600">{errors.fechaVencimiento.message}</p>}
                </div>
            )}

            {datos.modalidad === 'CUOTAS' && (
                <div className="space-y-3">
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <div className="space-y-1.5">
                            <Label htmlFor="cuotas">Cantidad de cuotas *</Label>
                            <Input id="cuotas" type="text" inputMode="numeric" autoComplete="off" placeholder={`${MIN_CUOTAS} a ${MAX_CUOTAS}`}
                                disabled={bloqueaEstructura} {...register('cuotas')} />
                            {errors.cuotas && <p className="text-sm text-red-600">{errors.cuotas.message}</p>}
                        </div>
                        <div className="space-y-1.5">
                            <Label htmlFor="fechaPrimeraCuota">Fecha de la primera cuota *</Label>
                            <Controller
                                name="fechaPrimeraCuota"
                                control={control}
                                render={({ field }) => (
                                    <DatePicker id="fechaPrimeraCuota" value={aFecha(field.value as string | undefined)} className={bloqueaEstructura ? 'pointer-events-none opacity-60' : undefined}
                                        onChange={(d) => field.onChange(dateToSqlDateString(d))} />
                                )}
                            />
                            {errors.fechaPrimeraCuota && <p className="text-sm text-red-600">{errors.fechaPrimeraCuota.message}</p>}
                        </div>
                    </div>
                    <p className="text-xs text-muted-foreground">Frecuencia mensual: una cuota por mes, el mismo día (en un mes más corto, el último día).</p>
                    {vistaPrevia && (
                        <div className="rounded-md border bg-muted/30 px-3 py-2 text-sm">
                            <p>
                                {vistaPrevia.length} cuotas de <span className="font-medium">{formatCurrency(vistaPrevia[vistaPrevia.length - 1].monto, moneda)}</span>
                                {vistaPrevia[0].monto !== vistaPrevia[vistaPrevia.length - 1].monto && (
                                    <> (las primeras de <span className="font-medium">{formatCurrency(vistaPrevia[0].monto, moneda)}</span>, para que la suma dé el total exacto)</>
                                )}
                            </p>
                            <p className="text-muted-foreground">
                                Primera: {formatDate(vistaPrevia[0].fecha)} · Última: {formatDate(vistaPrevia[vistaPrevia.length - 1].fecha)}
                            </p>
                        </div>
                    )}
                </div>
            )}

            <Opcionales plegados={false}>
                <div className="space-y-1.5">
                    <Label htmlFor="notas">Notas</Label>
                    <Textarea id="notas" rows={3} {...register('notas')} />
                </div>
            </Opcionales>

            <Button type="submit" disabled={isPending} className="w-full">
                {isPending ? 'Guardando...' : esEdicion ? 'Guardar cambios' : 'Registrar ingreso extraordinario'}
            </Button>
            {!esEdicion && (
                <p className="text-center text-xs text-muted-foreground">
                    Esto no acredita dinero en ninguna cuenta: sólo se acredita cuando registrás un cobro.
                </p>
            )}
        </form>
    );
}
