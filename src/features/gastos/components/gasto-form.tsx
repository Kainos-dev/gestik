// src/features/gastos/components/gasto-form.tsx
'use client';

import { useForm, useWatch, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useState, useTransition } from 'react';
import { confirmarSi } from '@/lib/confirmar';
import { crearCandado } from '@/lib/candado';
import { Opcionales } from '@/components/shared/opcionales';
import { toast } from 'sonner';
import { useRouter } from 'next/navigation';

import { GastoSchema, GastoInput, CATEGORIAS_GASTO, ORIGENES_FONDOS } from '../schema';
import { crearGasto, editarGasto } from '../actions';
import { Gasto } from '../types';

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
import { CATEGORIA_GASTO_LABELS, ORIGEN_FONDOS_LABELS } from '@/lib/constants';
import { MONEDAS, formatCurrency } from '@/lib/moneda';
import { formatDate } from '@/lib/utils';
import { parsearImporte } from '@/lib/importe';
import { DatePicker } from '@/components/shared/date-picker';

// El importe llega como texto mientras se escribe y como número al enviar.
function parsearImporteTexto(monto: unknown): string {
    const importe = parsearImporte(monto);
    return importe.ok ? String(importe.valor) : '';
}

interface GastoFormProps {
    gasto?: Gasto; // si viene, es edición
    onSuccess?: () => void;
    compacto?: boolean; // Panel Móvil: importe vacío, confirma y pliega las notas
}

export function GastoForm({ gasto, onSuccess, compacto }: GastoFormProps) {
    const router = useRouter();
    const [candado] = useState(crearCandado); // contra el doble toque
    const [isPending, startTransition] = useTransition();
    const esEdicion = Boolean(gasto);
    // Pago manual pendiente al que se parece el gasto, y con qué datos se avisó.
    const [parecido, setParecido] = useState<{ nombre: string; vencimiento: string; clave: string } | null>(null);

    const {
        register,
        handleSubmit,
        control,
        formState: { errors },
    } = useForm<GastoInput>({
        resolver: zodResolver(GastoSchema),
        defaultValues: {
            // Se conserva el vínculo al editar un gasto generado por un gasto
            // fijo — el form no tiene campo para esto, y sin mandarlo
            // editarGasto lo pisaba con NULL (lo convertía en gasto suelto).
            gastoFijoId: gasto?.gastoFijoId ?? undefined,
            // Sin valor por defecto a propósito: hay que elegirlo sí o sí.
            origenFondos: gasto?.origenFondos ?? undefined,
            categoria: gasto?.categoria ?? 'OTRO',
            descripcion: gasto?.descripcion ?? '',
            monto: gasto?.monto ?? (compacto ? '' : 0),
            moneda: gasto?.moneda ?? 'ARS',
            fecha: gasto?.fecha ?? new Date(),
            notas: gasto?.notas ?? '',
        },
    });

    const claveDe = (g: Pick<GastoInput, 'descripcion' | 'monto' | 'moneda'>) =>
        `${g.descripcion.trim()}|${parsearImporteTexto(g.monto)}|${g.moneda}`;
    const [descripcion, monto, moneda] = useWatch({ control, name: ['descripcion', 'monto', 'moneda'] });
    const parecidoVigente = parecido?.clave === claveDe({ descripcion, monto, moneda }) ? parecido : null;

    function onSubmit(data: GastoInput) {
        const clave = claveDe(data);
        
        const importe = formatCurrency(Number(parsearImporteTexto(data.monto)), data.moneda);
        if (!candado.tomar()) return;
        if (!confirmarSi(compacto, `¿Registrar el gasto "${data.descripcion}" de ${importe} desde ${ORIGEN_FONDOS_LABELS[data.origenFondos]}?`)) return candado.soltar();
        startTransition(async () => {
            try {
                if (esEdicion && gasto) {
                    const resultado = await editarGasto(gasto.id, data);
                    if (!resultado.ok) {
                        toast.error(resultado.error);
                        router.refresh();
                        return;
                    }
                    toast.success('Gasto actualizado');
                } else {
                    const resultado = await crearGasto(data, parecido?.clave === clave);
                    if (!resultado.ok) {
                        if (!resultado.parecido) {
                            toast.error(resultado.error);
                            return;
                        }
                        setParecido({ ...resultado.parecido, clave });
                        return;
                    }
                    toast.success('Gasto registrado');
                }
                router.refresh();
                onSuccess?.();
            } catch (error) {
                toast.error('Ocurrió un error al guardar el gasto');
                console.error(error);
            } finally {
                candado.soltar();
            }
        });
    }

    return (
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                    <Label htmlFor="categoria">Categoría *</Label>
                    <Controller
                        name="categoria"
                        control={control}
                        render={({ field }) => (
                            <Select value={field.value} onValueChange={field.onChange}>
                                <SelectTrigger id="categoria">
                                    <SelectValue>{(value: string) => CATEGORIA_GASTO_LABELS[value] ?? value}</SelectValue>
                                </SelectTrigger>
                                <SelectContent>
                                    {CATEGORIAS_GASTO.map((categoria) => (
                                        <SelectItem key={categoria} value={categoria}>
                                            {CATEGORIA_GASTO_LABELS[categoria]}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        )}
                    />
                </div>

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
            </div>

            <div className="space-y-1.5">
                <Label htmlFor="origenFondos">¿De dónde sale el dinero? *</Label>
                <Controller
                    name="origenFondos"
                    control={control}
                    render={({ field }) => (
                        <Select value={field.value ?? null} onValueChange={field.onChange}>
                            <SelectTrigger id="origenFondos" className="w-full">
                                <SelectValue placeholder="Elegir cuenta">
                                    {(value: string | null) =>
                                        (value && ORIGEN_FONDOS_LABELS[value]) ?? 'Elegir cuenta'
                                    }
                                </SelectValue>
                            </SelectTrigger>
                            <SelectContent>
                                {ORIGENES_FONDOS.map((origen) => (
                                    <SelectItem key={origen} value={origen}>
                                        {ORIGEN_FONDOS_LABELS[origen]}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    )}
                />
                <p className="text-xs text-muted-foreground">En ARQ, un gasto en dólares usa los USDC disponibles y, por lo que falte, pesos a la cotización cripto venta
                    (conversión estimada).</p>
                {errors.origenFondos && <p className="text-sm text-red-600">{errors.origenFondos.message}</p>}
            </div>

            <div className="space-y-1.5">
                <Label htmlFor="descripcion">Descripción *</Label>
                <Input id="descripcion" placeholder="Ej: Notebook nueva" {...register('descripcion')} />
                {errors.descripcion && <p className="text-sm text-red-600">{errors.descripcion.message}</p>}
            </div>

            <div className="space-y-1.5">
                <Label htmlFor="fecha">Fecha *</Label>
                <Controller
                    name="fecha"
                    control={control}
                    render={({ field }) => <DatePicker id="fecha" value={field.value as Date | undefined} onChange={field.onChange} />}
                />
                {errors.fecha && <p className="text-sm text-red-600">{errors.fecha.message}</p>}
            </div>

            <Opcionales plegados={compacto}>
                <div className="space-y-1.5">
                    <Label htmlFor="notas">Notas</Label>
                    <Textarea id="notas" rows={3} {...register('notas')} />
                </div>
            </Opcionales>

            {parecidoVigente && (
                <div role="alert" className="rounded-md border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
                    Se parece al pago pendiente de <strong>{parecidoVigente.nombre}</strong>, que vence el{' '}
                    {formatDate(parecidoVigente.vencimiento)}. Si es ése, no lo cargues acá: registralo desde Gastos
                    Fijos o Avisos, para que no quede pendiente ni se descuente dos veces.
                </div>
            )}

            <Button type="submit" disabled={isPending} className="w-full">
                {isPending
                    ? 'Guardando...'
                    : esEdicion
                      ? 'Guardar cambios'
                      : parecidoVigente
                        ? 'Es otro gasto: registrarlo igual'
                        : 'Registrar gasto'}
            </Button>
        </form>
    );
}
