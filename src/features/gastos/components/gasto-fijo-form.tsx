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
    MODALIDADES_PAGO,
    ORIGENES_FONDOS,
} from '../schema';
import { crearGastoFijo, editarGastoFijo } from '../actions';
import { GastoFijo, GastoPosterior } from '../types';
import { fechasDePago, proximoVencimientoAlEditar, siguientePago } from '../calendario';
import { MAX_CUOTAS, MIN_CUOTAS, fechasDeCuotas, importeCuota, tieneCuotasGeneradas } from '../cuotas';
import { hoyEnArgentina, seReactiva } from '@/features/services/calendario';
import { CampoEstado } from '@/features/vigencia/components/campo-estado';
import { vigenciaDeGastoFijo } from './vigencia-gasto-fijo';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ImporteInterpretadoCampo } from '@/components/shared/importe-interpretado';
import { Label } from '@/components/ui/label';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import {
    CATEGORIA_GASTO_LABELS,
    FRECUENCIA_GASTO_LABELS,
    MODALIDAD_PAGO_LABELS,
    ORIGEN_FONDOS_LABELS,
} from '@/lib/constants';
import { parsearImporte } from '@/lib/importe';
import { MONEDAS, formatCurrency, type Moneda } from '@/lib/moneda';
import { dateToSqlDateString, formatDate } from '@/lib/utils';
import { DatePicker } from '@/components/shared/date-picker';

interface GastoFijoFormProps {
    gastoFijo?: GastoFijo; // si viene, es edición
    onSuccess?: () => void;
}

function ResumenPlan({ total, moneda, primera, cuotas }: { total: unknown; moneda: Moneda; primera: Date; cuotas: number }) {
    const importe = parsearImporte(total);
    if (!importe.ok || importe.valor <= 0) return null;
    const cuota = (numero: number) => formatCurrency(importeCuota(importe.valor, cuotas, numero), moneda);
    const fechas = fechasDeCuotas(primera, cuotas);
    const distintas = Math.round(importe.valor * 100) % cuotas;
    return (
        <p className="text-xs">
            {distintas === 0
                ? `${cuotas} cuotas de ${cuota(1)}.`
                : `${distintas} de ${cuota(1)} y ${cuotas - distintas} de ${cuota(cuotas)} (suman justo el total).`}{' '}
            Del {formatDate(fechas[0])} al {formatDate(fechas[cuotas - 1])}, una por mes.
        </p>
    );
}

export function GastoFijoForm({ gastoFijo, onSuccess }: GastoFijoFormProps) {
    const router = useRouter();
    const [isPending, startTransition] = useTransition();
    const esEdicion = Boolean(gastoFijo);
    const esPlan = gastoFijo?.cuotas != null;
    // Con cuotas registradas (o anuladas, que se pueden restaurar) o vencidas sin pagar, el plan no cambia.
    const planFijo = esPlan && tieneCuotasGeneradas(gastoFijo);

    const {
        register,
        handleSubmit,
        control,
        watch,
        setValue,
        formState: { errors, isDirty },
    } = useForm<GastoFijoInput, undefined, GastoFijoDatos>({
        resolver: zodResolver(GastoFijoSchema),
        defaultValues: {
            nombre: gastoFijo?.nombre ?? '',
            // Si tuviera una categoría que ya no se ofrece, hay que elegir otra.
            categoria: gastoFijo
                ? CATEGORIAS_GASTO_FIJO.find((categoria) => categoria === gastoFijo.categoria)
                : 'SOFTWARE',
            // En un plan, el monto es el total de la compra.
            monto: gastoFijo?.montoTotal ?? gastoFijo?.monto ?? 0,
            moneda: gastoFijo?.moneda ?? 'ARS',
            frecuencia: gastoFijo?.frecuencia ?? 'MENSUAL',
            origenFondos: gastoFijo?.origenFondos ?? 'CUENTA',
            modalidadPago: gastoFijo?.modalidadPago ?? 'AUTOMATICO',
            // Medianoche UTC del día de hoy en Argentina (con new Date(), después de
            // las 21 hs quedaba la fecha de mañana).
            fechaInicio: gastoFijo?.fechaInicio ?? new Date(`${hoyEnArgentina()}T00:00:00Z`),
            // La de un plan la calcula el servidor: es la última cuota.
            fechaFin: esPlan ? null : (gastoFijo?.fechaFin ?? null),
            enCuotas: esPlan,
            cuotas: gastoFijo?.cuotas ?? '',
        },
    });

    const fechaInicio = watch('fechaInicio') as Date;
    const enCuotas = watch('enCuotas') ?? false;
    const moneda = watch('moneda');
    const fechaFin = enCuotas ? null : (watch('fechaFin') ?? null);
    const cantidad = Number(watch('cuotas'));
    const cuotas =
        enCuotas && Number.isInteger(cantidad) && cantidad >= MIN_CUOTAS && cantidad <= MAX_CUOTAS ? cantidad : null;
    const finalizar = watch('estado') === 'FINALIZADO';
    const hoy = hoyEnArgentina();

    // Lo que hay que confirmar, y con qué fechas se avisó: si cambian, se vuelve a pedir.
    const clave = `${dateToSqlDateString(new Date(fechaInicio))}|${enCuotas ? cantidad : fechaFin}`;
    const [aviso, setAviso] = useState<{ clave: string; gastos?: GastoPosterior[]; cuotas?: string[] } | null>(null);
    const avisoVigente = aviso?.clave === clave ? aviso : null;

    // Mismo calendario que usa el servidor, con lo que está cargado en el formulario.
    const regla = { fechaInicio, frecuencia: watch('frecuencia') };
    const reabre = Boolean(
        gastoFijo &&
            !enCuotas &&
            seReactiva(
                gastoFijo,
                { estado: finalizar ? 'FINALIZADO' : gastoFijo.estado, fechaFin, periodos: gastoFijo.periodos },
                hoy
            )
    );
    const proximo =
        gastoFijo && !esPlan
            ? proximoVencimientoAlEditar(gastoFijo, regla, gastoFijo.yaGenero)
            : siguientePago(fechaInicio, regla);
    const cambioCiclo = Boolean(
        gastoFijo &&
            !esPlan &&
            !enCuotas &&
            gastoFijo.yaGenero &&
            proximo?.getTime() !== proximoVencimientoAlEditar(gastoFijo, gastoFijo)?.getTime()
    );
    const esManual = watch('modalidadPago') === 'MANUAL';
    const cambiaModalidad = Boolean(gastoFijo && gastoFijo.modalidadPago !== watch('modalidadPago'));
    const pagos = fechasDePago(regla, proximo, 120, gastoFijo?.periodos).filter((pago) => !reabre || pago >= hoy);
    const ultimoIncluido = fechaFin ? pagos.findLast((pago) => pago <= fechaFin) : undefined;
    const primerExcluido = fechaFin ? pagos.find((pago) => pago > fechaFin) : undefined;

    function onSubmit(data: GastoFijoDatos) {
        startTransition(async () => {
            try {
                const resultado = gastoFijo
                    ? await editarGastoFijo(gastoFijo.id, data, avisoVigente !== null)
                    : await crearGastoFijo(data, avisoVigente !== null);
                if (!resultado.ok) {
                    if (resultado.gastosPosteriores || resultado.cuotasVencidas) {
                        setAviso({ clave, gastos: resultado.gastosPosteriores, cuotas: resultado.cuotasVencidas });
                    } else {
                        toast.error(resultado.error, { duration: 10000 });
                    }
                    return;
                }
                toast.success(esEdicion ? 'Gasto fijo actualizado' : 'Gasto fijo creado');
                router.refresh();
                onSuccess?.();
            } catch (error) {
                toast.error('Ocurrió un error al guardar el gasto fijo');
                console.error(error);
            }
        });
    }

    return (
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-3">
            <div className="space-y-1.5">
                <Label htmlFor="nombre">Nombre *</Label>
                <Input id="nombre" placeholder="Ej: Adobe Creative Cloud" {...register('nombre')} />
                {errors.nombre && <p className="text-sm text-red-600">{errors.nombre.message}</p>}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                    <Label htmlFor="monto">{enCuotas ? 'Monto total de la compra *' : 'Monto *'}</Label>
                    <div className="flex gap-2">
                        <Input
                            id="monto"
                            type="text"
                            inputMode="decimal"
                            autoComplete="off"
                            className="flex-1"
                            readOnly={planFijo}
                            {...register('monto')}
                        />
                        <Controller
                            name="moneda"
                            control={control}
                            render={({ field }) => (
                                <Select value={field.value} onValueChange={field.onChange} disabled={planFijo}>
                                    <SelectTrigger id="moneda" className="w-24">
                                        <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {MONEDAS.map((opcion) => (
                                            <SelectItem key={opcion} value={opcion}>
                                                {opcion}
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

                <CampoEstado
                    datos={gastoFijo && vigenciaDeGastoFijo(gastoFijo)}
                    finalizar={finalizar}
                    onFinalizar={(valor) =>
                        setValue('estado', valor ? 'FINALIZADO' : undefined, { shouldDirty: true })
                    }
                    hayCambios={isDirty}
                />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                    <Label htmlFor="fechaInicio">{enCuotas ? 'Fecha de la primera cuota *' : 'Fecha de inicio *'}</Label>
                    {planFijo ? (
                        <Input id="fechaInicio" readOnly value={formatDate(fechaInicio)} />
                    ) : (
                        <Controller
                            name="fechaInicio"
                            control={control}
                            render={({ field }) => (
                                <DatePicker
                                    id="fechaInicio"
                                    value={field.value as Date | undefined}
                                    onChange={field.onChange}
                                />
                            )}
                        />
                    )}
                    {errors.fechaInicio && <p className="text-sm text-red-600">{errors.fechaInicio.message}</p>}
                </div>

                <div className="space-y-1.5">
                    <Label htmlFor="fechaFin">
                        {enCuotas ? 'Fecha de finalización (última cuota)' : 'Fecha de finalización (opcional)'}
                    </Label>
                    {enCuotas ? (
                        <Input
                            id="fechaFin"
                            readOnly
                            value={cuotas ? formatDate(fechasDeCuotas(fechaInicio, cuotas)[cuotas - 1]) : ''}
                            placeholder="Se calcula sola"
                        />
                    ) : (
                        <Controller
                            name="fechaFin"
                            control={control}
                            render={({ field }) => (
                                <DatePicker
                                    id="fechaFin"
                                    value={field.value ? new Date(`${field.value}T00:00:00Z`) : undefined}
                                    onChange={(fecha) => field.onChange(dateToSqlDateString(fecha))}
                                    onClear={() => field.onChange(null)}
                                    placeholder="Sin finalización"
                                    marcados={pagos}
                                    leyendaMarcados="Día de pago"
                                    desde={fechaInicio}
                                    mesInicial={proximo ?? fechaInicio}
                                />
                            )}
                        />
                    )}
                    {errors.fechaFin && <p className="text-sm text-red-600">{errors.fechaFin.message}</p>}
                </div>
            </div>
            {fechaFin && (
                <p className="text-xs">
                    Incluye los pagos hasta ese día.{' '}
                    {ultimoIncluido
                        ? `Último por generar: ${formatDate(ultimoIncluido)}.`
                        : 'No queda ninguno por generar.'}
                    {primerExcluido && ` El del ${formatDate(primerExcluido)} queda afuera.`}
                </p>
            )}
            {cambioCiclo && pagos.length > 0 && (
                <p className="text-xs">
                    Próximo pago: {formatDate(pagos[0])}. Lo que ya se generó no se repite.
                </p>
            )}
            {reabre && (
                <p className="text-xs text-muted-foreground">
                    Este gasto ya había terminado: no se generan los pagos entre su finalización anterior y hoy.
                </p>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                    <Label htmlFor="categoria">Categoría *</Label>
                    <Controller
                        name="categoria"
                        control={control}
                        render={({ field }) => (
                            <Select value={field.value ?? null} onValueChange={field.onChange}>
                                <SelectTrigger id="categoria" className="w-full">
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
                            <Select
                                value={enCuotas ? 'MENSUAL' : field.value}
                                onValueChange={field.onChange}
                                disabled={enCuotas}
                            >
                                <SelectTrigger id="frecuencia" className="w-full">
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

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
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
                    {watch('origenFondos') === 'ARQ' && moneda === 'USD' && (
                        <p className="text-xs text-muted-foreground">
                            Gestik descuenta primero los USDC (regla provisional, sin confirmar con ARQ) y, por lo
                            que falte, pesos al dólar cripto venta (estimado).
                        </p>
                    )}
                    {errors.origenFondos && <p className="text-sm text-red-600">{errors.origenFondos.message}</p>}
                </div>

                <div className="space-y-1.5">
                    <Label htmlFor="modalidadPago">Modalidad de pago *</Label>
                    <Controller
                        name="modalidadPago"
                        control={control}
                        render={({ field }) => (
                            <Select value={field.value} onValueChange={field.onChange}>
                                <SelectTrigger id="modalidadPago" className="w-full">
                                    <SelectValue>{(value: string) => MODALIDAD_PAGO_LABELS[value]}</SelectValue>
                                </SelectTrigger>
                                <SelectContent>
                                    {MODALIDADES_PAGO.map((modalidad) => (
                                        <SelectItem key={modalidad} value={modalidad}>
                                            {MODALIDAD_PAGO_LABELS[modalidad]}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        )}
                    />
                    <p className="text-xs text-muted-foreground">
                        {esManual
                            ? 'Queda pendiente: se descuenta recién al registrar el pago.'
                            : 'Se registra y se descuenta solo en su fecha, sin confirmación del proveedor.'}
                        {cambiaModalidad && ' Lo que ya se generó no cambia.'}
                    </p>
                </div>

                <div className="grid grid-cols-[auto_1fr] gap-3">
                    <div className="space-y-1.5">
                        <Label htmlFor="enCuotas" className="whitespace-nowrap">¿Se paga en cuotas?</Label>
                        <Controller
                            name="enCuotas"
                            control={control}
                            render={({ field }) => (
                                <Select
                                    value={field.value ? 'SI' : 'NO'}
                                    onValueChange={(valor) => field.onChange(valor === 'SI')}
                                    disabled={planFijo}
                                >
                                    <SelectTrigger id="enCuotas" className="w-full">
                                        <SelectValue>{(valor: string) => (valor === 'SI' ? 'Sí' : 'No')}</SelectValue>
                                    </SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="NO">No</SelectItem>
                                        <SelectItem value="SI">Sí</SelectItem>
                                    </SelectContent>
                                </Select>
                            )}
                        />
                    </div>
                    {enCuotas && (
                        <div className="space-y-1.5">
                            <Label htmlFor="cuotas">Cuotas *</Label>
                            <Input
                                id="cuotas"
                                type="text"
                                inputMode="numeric"
                                autoComplete="off"
                                placeholder="Ej: 6"
                                readOnly={planFijo}
                                {...register('cuotas')}
                            />
                        </div>
                    )}
                </div>
            </div>
            {enCuotas && errors.cuotas && <p className="text-sm text-red-600">{errors.cuotas.message}</p>}
            {cuotas && <ResumenPlan total={watch('monto')} moneda={moneda} primera={fechaInicio} cuotas={cuotas} />}
            {planFijo && (
                <p className="text-xs text-muted-foreground">
                    Pagadas: {gastoFijo.cuotasPagadas}. Pendientes: {gastoFijo.cuotas! - gastoFijo.cuotasPagadas}. Como ya hay cuotas registradas o vencidas, el total, la moneda, la fecha y la cantidad no se pueden cambiar.
                </p>
            )}

            {avisoVigente?.gastos && (
                <div role="alert" className="space-y-2 rounded-md border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
                    <p className="font-medium">Ya hay gastos o vencimientos después de esa fecha:</p>
                    <ul className="list-disc pl-5">
                        {avisoVigente.gastos.map((gasto) => (
                            <li key={gasto.id}>
                                {formatDate(gasto.fecha)}: {formatCurrency(gasto.monto, gasto.moneda)}
                                {gasto.pendiente && ' (sin pagar)'}
                            </li>
                        ))}
                    </ul>
                    <p>
                        No se borran: si guardás igual, se conservan y siguen contando en los saldos. Si alguno no
                        corresponde, anulalo en Historial de Gastos. Los que están sin pagar siguen pendientes: si
                        no corresponden, descartalos desde «Registrar pago».
                    </p>
                </div>
            )}
            {avisoVigente?.cuotas && (
                <div role="alert" className="rounded-md border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
                    {esManual
                        ? 'Van a quedar pendientes de pago las cuotas del '
                        : 'La próxima corrida automática va a registrar y descontar las cuotas del '}
                    {avisoVigente.cuotas.map(formatDate).join(', ')}. Si ya están cargadas como gastos, no guardes: poné
                    como total lo que falta pagar y como primera cuota la próxima.
                </div>
            )}

            <Button type="submit" disabled={isPending} className="w-full">
                {isPending
                    ? 'Guardando...'
                    : avisoVigente?.gastos
                      ? 'Guardar y conservar esos gastos'
                      : avisoVigente?.cuotas
                        ? esManual
                          ? 'Guardar y dejarlas pendientes'
                          : 'Guardar y registrar esas cuotas'
                        : esEdicion
                          ? 'Guardar cambios'
                          : 'Crear gasto fijo'}
            </Button>
        </form>
    );
}
