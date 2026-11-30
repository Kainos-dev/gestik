// src/features/gastos/components/gasto-fijo-form.tsx
'use client';

import { useForm, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useState, useTransition } from 'react';
import { toast } from 'sonner';
import { useRouter } from 'next/navigation';

import {
    GastoFijoSchema,
    GastoFijoInput,
    GastoFijoDatos,
    CATEGORIAS_GASTO_FIJO,
    FRECUENCIAS_GASTO,
    ESTADOS_GASTO_FIJO,
    ORIGENES_FONDOS,
} from '../schema';
import { crearGastoFijo, editarGastoFijo } from '../actions';
import { GastoFijo, GastoPosterior } from '../types';
import { fechasDePago, proximoVencimientoAlEditar, seReabre, siguientePago } from '../calendario';
import { hoyEnArgentina } from '@/features/services/calendario';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ImporteInterpretadoCampo } from '@/components/shared/importe-interpretado';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { CATEGORIA_GASTO_LABELS, FRECUENCIA_GASTO_LABELS, ESTADO_STYLES, ORIGEN_FONDOS_LABELS } from '@/lib/constants';
import { MONEDAS, formatCurrency } from '@/lib/moneda';
import { dateToSqlDateString, formatDate } from '@/lib/utils';
import { DatePicker } from '@/components/shared/date-picker';

interface GastoFijoFormProps {
    gastoFijo?: GastoFijo; // si viene, es edición
    onSuccess?: () => void;
}

export function GastoFijoForm({ gastoFijo, onSuccess }: GastoFijoFormProps) {
    const router = useRouter();
    const [isPending, startTransition] = useTransition();
    const esEdicion = Boolean(gastoFijo);

    const {
        register,
        handleSubmit,
        control,
        watch,
        formState: { errors },
    } = useForm<GastoFijoInput, undefined, GastoFijoDatos>({
        resolver: zodResolver(GastoFijoSchema),
        defaultValues: {
            nombre: gastoFijo?.nombre ?? '',
            // Si tuviera una categoría que ya no se ofrece, hay que elegir otra.
            categoria: gastoFijo
                ? CATEGORIAS_GASTO_FIJO.find((categoria) => categoria === gastoFijo.categoria)
                : 'SOFTWARE',
            monto: gastoFijo?.monto ?? 0,
            moneda: gastoFijo?.moneda ?? 'ARS',
            frecuencia: gastoFijo?.frecuencia ?? 'MENSUAL',
            origenFondos: gastoFijo?.origenFondos ?? 'CUENTA',
            // Medianoche UTC del día de hoy en Argentina (con new Date(), después de
            // las 21 hs quedaba la fecha de mañana).
            fechaInicio: gastoFijo?.fechaInicio ?? new Date(`${hoyEnArgentina()}T00:00:00Z`),
            fechaFin: gastoFijo?.fechaFin ?? null,
            estado: gastoFijo?.estado,
            notas: gastoFijo?.notas ?? '',
        },
    });

    const fechaInicio = watch('fechaInicio') as Date;
    const fechaFin = watch('fechaFin') ?? null;
    const hoy = hoyEnArgentina();

    // Gastos ya registrados después de la fecha elegida: se guarda para qué
    // fecha se avisó, así que elegir otra vuelve a pedir la confirmación.
    const [conflicto, setConflicto] = useState<{ fechaFin: string | null; gastos: GastoPosterior[] } | null>(null);
    const conflictoVigente = conflicto && conflicto.fechaFin === fechaFin ? conflicto.gastos : null;

    // Mismo calendario que usa el servidor, con lo que está cargado en el formulario.
    const regla = { fechaInicio, frecuencia: watch('frecuencia') };
    const reabre = Boolean(gastoFijo && seReabre(gastoFijo.fechaFin, fechaFin, hoy));
    const proximo = gastoFijo
        ? proximoVencimientoAlEditar(gastoFijo, { ...regla, fechaFin }, hoy)
        : siguientePago(fechaInicio, regla);
    const pagos = fechasDePago(regla, proximo);
    const ultimoIncluido = fechaFin ? pagos.findLast((pago) => pago <= fechaFin) : undefined;
    const primerExcluido = fechaFin ? pagos.find((pago) => pago > fechaFin) : undefined;

    function onSubmit(data: GastoFijoDatos) {
        startTransition(async () => {
            try {
                if (esEdicion && gastoFijo) {
                    const resultado = await editarGastoFijo(gastoFijo.id, data, Boolean(conflictoVigente));
                    if (!resultado.ok) {
                        if (resultado.gastosPosteriores) {
                            setConflicto({ fechaFin: data.fechaFin, gastos: resultado.gastosPosteriores });
                        } else {
                            toast.error(resultado.error);
                        }
                        return;
                    }
                    toast.success('Gasto fijo actualizado');
                } else {
                    await crearGastoFijo(data);
                    toast.success('Gasto fijo creado');
                }
                router.refresh();
                onSuccess?.();
            } catch (error) {
                toast.error('Ocurrió un error al guardar el gasto fijo');
                console.error(error);
            }
        });
    }

    return (
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
            <div className="space-y-1.5">
                <Label htmlFor="nombre">Nombre *</Label>
                <Input id="nombre" placeholder="Ej: Adobe Creative Cloud" {...register('nombre')} />
                {errors.nombre && <p className="text-sm text-red-600">{errors.nombre.message}</p>}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                    <Label htmlFor="categoria">Categoría *</Label>
                    <Controller
                        name="categoria"
                        control={control}
                        render={({ field }) => (
                            <Select value={field.value ?? null} onValueChange={field.onChange}>
                                <SelectTrigger id="categoria">
                                    <SelectValue>
                                        {(value: string | null) => (value && CATEGORIA_GASTO_LABELS[value]) ?? 'Elegir categoría'}
                                    </SelectValue>
                                </SelectTrigger>
                                <SelectContent>
                                    {CATEGORIAS_GASTO_FIJO.map((categoria) => (
                                        <SelectItem key={categoria} value={categoria}>
                                            {CATEGORIA_GASTO_LABELS[categoria]}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        )}
                    />
                    {errors.categoria && <p className="text-sm text-red-600">{errors.categoria.message}</p>}
                </div>

                <div className="space-y-1.5">
                    <Label htmlFor="frecuencia">Frecuencia *</Label>
                    <Controller
                        name="frecuencia"
                        control={control}
                        render={({ field }) => (
                            <Select value={field.value} onValueChange={field.onChange}>
                                <SelectTrigger id="frecuencia">
                                    <SelectValue>{(value: string) => FRECUENCIA_GASTO_LABELS[value] ?? value}</SelectValue>
                                </SelectTrigger>
                                <SelectContent>
                                    {FRECUENCIAS_GASTO.map((frecuencia) => (
                                        <SelectItem key={frecuencia} value={frecuencia}>
                                            {FRECUENCIA_GASTO_LABELS[frecuencia]}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        )}
                    />
                </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                    <Label htmlFor="monto">Monto *</Label>
                    <div className="flex gap-2">
                        <Input id="monto" type="text" inputMode="decimal" autoComplete="off" className="flex-1" {...register('monto')} />
                        <Controller
                            name="moneda"
                            control={control}
                            render={({ field }) => (
                                <Select value={field.value} onValueChange={field.onChange}>
                                    <SelectTrigger id="moneda" className="w-24">
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {MONEDAS.map((moneda) => (
                                            <SelectItem key={moneda} value={moneda}>
                                                {moneda}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            )}
                        />
                    </div>
                    <ImporteInterpretadoCampo control={control} name="monto" monedaCampo="moneda" />
                    {errors.monto && <p className="text-sm text-red-600">{errors.monto.message}</p>}
                </div>

                <div className="space-y-1.5">
                    <Label htmlFor="fechaInicio">Fecha de inicio *</Label>
                    <Controller
                        name="fechaInicio"
                        control={control}
                        render={({ field }) => (
                            <DatePicker id="fechaInicio" value={field.value as Date | undefined} onChange={field.onChange} />
                        )}
                    />
                    {errors.fechaInicio && <p className="text-sm text-red-600">{errors.fechaInicio.message}</p>}
                </div>
            </div>

            <div className="space-y-1.5">
                <Label htmlFor="fechaFin">Fecha de finalización (opcional)</Label>
                <Controller
                    name="fechaFin"
                    control={control}
                    render={({ field }) => (
                        <DatePicker
                            id="fechaFin"
                            value={field.value ? new Date(`${field.value}T00:00:00Z`) : undefined}
                            onChange={(fecha) => field.onChange(dateToSqlDateString(fecha))}
                            onClear={() => field.onChange(null)}
                            placeholder="Sin finalización programada"
                            marcados={pagos}
                            leyendaMarcados="Día de pago"
                            desde={fechaInicio}
                            mesInicial={proximo ?? fechaInicio}
                        />
                    )}
                />
                <p className="text-xs text-muted-foreground">
                    Se incluyen los pagos hasta ese día, inclusive. Después no se generan más ni cuenta en los totales
                    de los meses siguientes.
                </p>
                {fechaFin && (
                    <p className="text-xs">
                        {ultimoIncluido
                            ? `Último pago por generar: ${formatDate(ultimoIncluido)}.`
                            : 'No queda ningún pago por generar.'}
                        {primerExcluido && ` El del ${formatDate(primerExcluido)} queda afuera.`}
                    </p>
                )}
                {reabre && (
                    <p className="text-xs text-muted-foreground">
                        Este gasto ya había terminado: no se generan los pagos anteriores a hoy.
                    </p>
                )}
                {errors.fechaFin && <p className="text-sm text-red-600">{errors.fechaFin.message}</p>}
            </div>

            {conflictoVigente && (
                <div role="alert" className="space-y-2 rounded-md border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
                    <p className="font-medium">Hay gastos ya registrados después de esa fecha:</p>
                    <ul className="list-disc pl-5">
                        {conflictoVigente.map((gasto) => (
                            <li key={gasto.id}>
                                {formatDate(gasto.fecha)}: {formatCurrency(gasto.monto, gasto.moneda)}
                            </li>
                        ))}
                    </ul>
                    <p>
                        No se borran: si guardás igual, se conservan y siguen contando en los saldos. Si alguno no
                        corresponde, anulalo en Historial de Gastos.
                    </p>
                </div>
            )}

            <div className="space-y-1.5">
                <Label htmlFor="origenFondos">Cuenta de pago</Label>
                <Controller
                    name="origenFondos"
                    control={control}
                    render={({ field }) => (
                        <Select value={field.value} onValueChange={field.onChange}>
                            <SelectTrigger id="origenFondos" className="w-full">
                                <SelectValue>{(value: string) => ORIGEN_FONDOS_LABELS[value]}</SelectValue>
                            </SelectTrigger>
                            <SelectContent>
                                {ORIGENES_FONDOS.map((origen) => (
                                    <SelectItem key={origen} value={origen}>{ORIGEN_FONDOS_LABELS[origen]}</SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    )}
                />
                <p className="text-xs text-muted-foreground">En ARQ, el gasto en dólares se descuenta del saldo en USDC.</p>
                {errors.origenFondos && <p className="text-sm text-red-600">{errors.origenFondos.message}</p>}
            </div>

            {esEdicion && (
                <div className="space-y-1.5">
                    <Label htmlFor="estado">Estado</Label>
                    <Controller
                        name="estado"
                        control={control}
                        render={({ field }) => (
                            <Select value={field.value} onValueChange={field.onChange}>
                                <SelectTrigger id="estado">
                                    <SelectValue placeholder="Seleccionar estado">
                                        {(value: string) => ESTADO_STYLES[value]?.label ?? value}
                                    </SelectValue>
                                </SelectTrigger>
                                <SelectContent>
                                    {ESTADOS_GASTO_FIJO.map((estado) => (
                                        <SelectItem key={estado} value={estado}>
                                            {ESTADO_STYLES[estado]?.label ?? estado}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        )}
                    />
                </div>
            )}

            <div className="space-y-1.5">
                <Label htmlFor="notas">Notas</Label>
                <Textarea id="notas" rows={3} {...register('notas')} />
            </div>

            <Button type="submit" disabled={isPending} className="w-full">
                {isPending
                    ? 'Guardando...'
                    : conflictoVigente
                      ? 'Guardar y conservar esos gastos'
                      : esEdicion
                        ? 'Guardar cambios'
                        : 'Crear gasto fijo'}
            </Button>
        </form>
    );
}
