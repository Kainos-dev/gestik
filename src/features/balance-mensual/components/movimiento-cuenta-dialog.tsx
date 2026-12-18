// src/features/balance-mensual/components/movimiento-cuenta-dialog.tsx
'use client';

import { useState, useTransition } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { toast } from 'sonner';
import { useRouter } from 'next/navigation';
import { ArrowLeftRight, Minus, Plus } from 'lucide-react';

import { CUENTAS_MANUALES, MovimientoCuentaSchema, MovimientoCuentaInput } from '../schema';
import { registrarMovimientoCuenta } from '../actions';
import { ORIGEN_FONDOS_LABELS } from '@/lib/constants';
import { confirmarSi } from '@/lib/confirmar';
import { crearCandado } from '@/lib/candado';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ImporteInterpretadoCampo } from '@/components/shared/importe-interpretado';
import { Label } from '@/components/ui/label';
import { DatePicker } from '@/components/shared/date-picker';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from '@/components/ui/dialog';

type TipoMovimientoManual = MovimientoCuentaInput['tipo'];
type CuentaManual = MovimientoCuentaInput['cuenta'];

const TEXTOS = {
    INGRESO: { boton: 'Ingresar', titulo: 'Ingresar Dinero', descripcion: 'Registrá dinero recibido por fuera de Gestik.', exito: 'Ingreso registrado', icono: Plus },
    RETIRO: { boton: 'Retirar', titulo: 'Retirar Dinero', descripcion: 'Registrá una salida externa que todavía no asentaste como gasto o reposición.', exito: 'Retiro registrado', icono: Minus },
    TRANSFERENCIA: { boton: 'Transferir', titulo: 'Transferir Dinero', descripcion: 'Mové pesos entre tus cuentas con una sola operación.', exito: 'Transferencia registrada', icono: ArrowLeftRight },
} satisfies Record<TipoMovimientoManual, { boton: string; titulo: string; descripcion: string; exito: string; icono: typeof Plus }>;

const selectClassName = 'h-9 w-full rounded-md border bg-background px-2 text-sm';

export function MovimientoCuentaForm({
    tipo,
    cuenta,
    operacionId,
    onSuccess,
    confirmar,
}: {
    confirmar?: boolean;
    tipo: TipoMovimientoManual;
    cuenta: CuentaManual;
    operacionId: string;
    onSuccess: () => void;
}) {
    const textos = TEXTOS[tipo];
    const router = useRouter();
    const [isPending, startTransition] = useTransition();
    const [candado] = useState(crearCandado); // contra el doble toque

    const {
        register,
        control,
        handleSubmit,
        formState: { errors },
    } = useForm<MovimientoCuentaInput>({
        resolver: zodResolver(MovimientoCuentaSchema),
        defaultValues: { tipo, cuenta, moneda: 'ARS', monto: undefined, fecha: new Date(), descripcion: '' },
    });

    const moneda = useWatch({ control, name: 'moneda' });

    function onSubmit(data: MovimientoCuentaInput) {
        if (isPending) return;
        const unidad = data.moneda === 'USDC' ? 'USDC' : 'ARS';
        const destino = data.destino ? ` a ${ORIGEN_FONDOS_LABELS[data.destino]}` : '';
        if (!candado.tomar()) return;
        if (!confirmarSi(confirmar, `¿${textos.boton} ${data.monto} ${unidad} · ${ORIGEN_FONDOS_LABELS[cuenta]}${destino}?`)) return candado.soltar();
        startTransition(async () => {
            try {
                const resultado = await registrarMovimientoCuenta({ ...data, operacionId });
                if (!resultado.ok) {
                    toast.error(resultado.error);
                    return;
                }
                toast.success(textos.exito);
                router.refresh();
                onSuccess();
            } catch (error) {
                toast.error('Ocurrió un error al guardar el movimiento');
                console.error(error);
            } finally {
                candado.soltar();
            }
        });
    }

    return (
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
            {tipo === 'TRANSFERENCIA' && (
                <div className="space-y-1.5">
                    <Label htmlFor="destino">Cuenta de destino *</Label>
                    <select id="destino" className={selectClassName} defaultValue="" {...register('destino', { setValueAs: (value) => value || undefined })}>
                        <option value="" disabled>Elegir cuenta</option>
                        {CUENTAS_MANUALES.filter((opcion) => opcion !== cuenta).map((opcion) => (
                            <option key={opcion} value={opcion}>{ORIGEN_FONDOS_LABELS[opcion]}</option>
                        ))}
                    </select>
                    {errors.destino && <p className="text-sm text-red-600">{errors.destino.message}</p>}
                </div>
            )}
            {cuenta === 'ARQ' && tipo !== 'TRANSFERENCIA' && (
                <div className="space-y-1.5">
                    <Label htmlFor="moneda">Moneda</Label>
                    <select id="moneda" className={selectClassName} {...register('moneda')}>
                        <option value="ARS">ARS</option>
                        <option value="USDC">USDC</option>
                    </select>
                    {errors.moneda && <p className="text-sm text-red-600">{errors.moneda.message}</p>}
                    {tipo === 'RETIRO' && moneda === 'USDC' && (
                        <p className="text-xs text-muted-foreground">
                            Si los USDC no alcanzan, el resto sale de los pesos de ARQ al dólar cripto venta (conversión
                            estimada, sin confirmar).
                        </p>
                    )}
                </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                    <Label htmlFor="monto">Monto ({moneda ?? 'ARS'}) *</Label>
                    <Input id="monto" type="text" inputMode="decimal" autoComplete="off" placeholder="Ej: 50.000" {...register('monto')} />
                    {moneda !== 'USDC' && <ImporteInterpretadoCampo control={control} name="monto" moneda="ARS" />}
                    {errors.monto && <p className="text-sm text-red-600">{errors.monto.message}</p>}
                </div>
                <div className="space-y-1.5">
                    <Label htmlFor="fecha">Fecha *</Label>
                    <Controller
                        control={control}
                        name="fecha"
                        render={({ field }) => (
                            <DatePicker id="fecha" value={field.value as Date | undefined} onChange={field.onChange} />
                        )}
                    />
                    {errors.fecha && <p className="text-sm text-red-600">{errors.fecha.message}</p>}
                </div>
            </div>

            <div className="space-y-1.5">
                <Label htmlFor="descripcion">Descripción</Label>
                <Input id="descripcion" placeholder="Opcional" {...register('descripcion')} />
                {errors.descripcion && <p className="text-sm text-red-600">{errors.descripcion.message}</p>}
            </div>

            <Button type="submit" disabled={isPending} className="w-full">
                {isPending ? 'Guardando...' : textos.boton}
            </Button>
        </form>
    );
}

function MovimientoCuentaDialog({ tipo, cuenta }: { tipo: TipoMovimientoManual; cuenta: CuentaManual }) {
    const [operacionId, setOperacionId] = useState<string | null>(null);
    const textos = TEXTOS[tipo];
    const Icono = textos.icono;

    return (
        <Dialog open={operacionId !== null} onOpenChange={(abierto) => setOperacionId(abierto ? crypto.randomUUID() : null)}>
            <DialogTrigger
                render={
                    <Button variant="outline" size="sm" className="px-2">
                        <Icono className="h-4 w-4" />
                        {textos.boton}
                    </Button>
                }
            />
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{textos.titulo} · {ORIGEN_FONDOS_LABELS[cuenta]}</DialogTitle>
                    <DialogDescription>{textos.descripcion}</DialogDescription>
                </DialogHeader>
                {operacionId && <MovimientoCuentaForm tipo={tipo} cuenta={cuenta} operacionId={operacionId} onSuccess={() => setOperacionId(null)} />}
            </DialogContent>
        </Dialog>
    );
}

export function AccionesCuenta({ cuenta }: { cuenta: CuentaManual }) {
    return (
        <div className="flex flex-wrap gap-1.5">
            <MovimientoCuentaDialog tipo="INGRESO" cuenta={cuenta} />
            <MovimientoCuentaDialog tipo="RETIRO" cuenta={cuenta} />
            <MovimientoCuentaDialog tipo="TRANSFERENCIA" cuenta={cuenta} />
        </div>
    );
}
