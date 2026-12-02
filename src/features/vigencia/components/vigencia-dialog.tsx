// src/features/vigencia/components/vigencia-dialog.tsx
'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { hoyEnArgentina } from '@/features/services/calendario';
import { DatePicker } from '@/components/shared/date-picker';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { formatCurrency, type Moneda } from '@/lib/moneda';
import { dateToSqlDateString, formatDate } from '@/lib/utils';
import {
    desactivableDesde,
    errorAlDesactivar,
    errorAlReactivar,
    periodoEnCurso,
    periodosAlReactivar,
    reactivableDesde,
    type PeriodoDesactivado,
    type Vigencia,
} from '../periodos';

export interface RegistroPosterior {
    id: string;
    fecha: string; // "YYYY-MM-DD"
    monto: number;
    moneda: Moneda;
    impedimentoRetiro?: string;
    pendiente?: true; // vencimiento de un gasto manual, sin pagar
}

export type ResultadoVigencia = { ok: true } | { ok: false; error: string; posteriores?: RegistroPosterior[] };

export interface DatosVigencia extends Vigencia {
    bloqueo?: string; // si viene, no se puede desactivar ni finalizar a mano: el diálogo sólo lo explica
    nombre: string;
    registros: string; // "cargos" o "gastos"
    dondeGestionarlos: string;
    primeraSinGenerar: string | null; // ver periodosAlReactivar
    // Próximas fechas ("YYYY-MM-DD") con esos períodos, hasta la finalización.
    proximas: (periodos: PeriodoDesactivado[]) => string[];
    desactivar: (desde: string, conservar: boolean) => Promise<ResultadoVigencia>;
    desactivarYQuitar?: (desde: string, motivo: string, cargos: RegistroPosterior[]) => Promise<ResultadoVigencia>;
    reactivar: (fecha: string) => Promise<ResultadoVigencia>;
}

/** Desactivar (si está activo) o reactivar, siempre con una fecha. */
export function VigenciaDialog({
    datos,
    open,
    onOpenChange,
}: {
    datos: DatosVigencia;
    open: boolean;
    onOpenChange: (open: boolean) => void;
}) {
    const reactiva = datos.estadoEfectivo !== 'ACTIVO';
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-h-[90vh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>
                        {reactiva ? 'Reactivar' : 'Desactivar'} &quot;{datos.nombre}&quot;
                    </DialogTitle>
                </DialogHeader>
                {/* Se desmonta al cerrar: cada vez arranca con la fecha de hoy. */}
                {datos.bloqueo ? (
                    <p className="text-sm">{datos.bloqueo}</p>
                ) : (
                    <Contenido datos={datos} reactiva={reactiva} onListo={() => onOpenChange(false)} />
                )}
            </DialogContent>
        </Dialog>
    );
}

function Contenido({ datos, reactiva, onListo }: { datos: DatosVigencia; reactiva: boolean; onListo: () => void }) {
    const router = useRouter();
    const [isPending, startTransition] = useTransition();
    const hoy = hoyEnArgentina();
    const [fecha, setFecha] = useState(hoy);
    const [posteriores, setPosteriores] = useState<RegistroPosterior[] | null>(null);

    const [motivo, setMotivo] = useState('');
    const { registros, periodos, desactivarYQuitar } = datos;
    const enCurso = periodoEnCurso(periodos, hoy);
    const error = reactiva ? errorAlReactivar(datos, fecha, hoy) : errorAlDesactivar(datos, fecha, hoy);
    const desde = reactiva ? reactivableDesde(datos, hoy) : desactivableDesde(periodos);
    const proximas =
        reactiva && !error ? datos.proximas(periodosAlReactivar(periodos, fecha, hoy, datos.primeraSinGenerar)) : [];
    const aGenerar = proximas.filter((dia) => dia <= hoy);
    const anteriores = periodos.filter((p) => p !== enCurso && p.desde !== p.hasta);

    function guardar(quitar = false) {
        startTransition(async () => {
            try {
                const resultado = reactiva
                    ? await datos.reactivar(fecha)
                    : quitar && posteriores && desactivarYQuitar
                      ? await desactivarYQuitar(fecha, motivo, posteriores)
                      : await datos.desactivar(fecha, posteriores !== null);
                if (!resultado.ok) {
                    if (resultado.posteriores) setPosteriores(resultado.posteriores);
                    else toast.error(resultado.error, { duration: 10000 });
                    return;
                }
                toast.success(`${reactiva ? 'Reactivado' : 'Desactivado'} desde el ${formatDate(fecha)}`);
                router.refresh();
                onListo();
            } catch (err) {
                toast.error('Ocurrió un error al guardar el cambio');
                console.error(err);
            }
        });
    }

    return (
        <div className="space-y-4">
            {enCurso && (
                <p className="text-sm text-muted-foreground">
                    Desactivado desde el {formatDate(enCurso.desde)}
                    {enCurso.hasta && `. Se reactiva el ${formatDate(enCurso.hasta)}: podés cambiar esa fecha`}.
                </p>
            )}

            <div className="space-y-1.5">
                <Label htmlFor="fechaVigencia">{reactiva ? 'Fecha de reactivación' : 'Desactivar desde'} *</Label>
                <DatePicker
                    id="fechaVigencia"
                    value={new Date(`${fecha}T00:00:00Z`)}
                    onChange={(elegida) => {
                        setFecha(dateToSqlDateString(elegida));
                        setPosteriores(null);
                    }}
                    desde={desde ? new Date(`${desde}T00:00:00Z`) : undefined}
                />
                <p className="text-xs text-muted-foreground">
                    {reactiva
                        ? `Los ${registros} conservan su día habitual. No se generan los que cayeron mientras estuvo desactivado.`
                        : `Desde ese día no se generan ni se proyectan ${registros}. Los anteriores se conservan.`}
                </p>
                {error && <p className="text-sm text-red-600">{error}</p>}
            </div>

            {reactiva && !error && (
                <p className="text-sm">
                    {proximas.length > 0
                        ? `Próximas fechas: ${proximas.slice(0, 3).map(formatDate).join(', ')}.`
                        : `No queda ninguno de los ${registros} por generar.`}
                </p>
            )}
            {aGenerar.length > 0 && (
                <p role="alert" className="rounded-md border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
                    En la próxima corrida automática se van a generar los {registros} del{' '}
                    {aGenerar.map(formatDate).join(', ')}.
                </p>
            )}

            {posteriores && (
                <div role="alert" className="space-y-2 rounded-md border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
                    <p className="font-medium">Hay {posteriores.length} {registros} desde esa fecha.</p>
                    <ul className="list-disc pl-5">
                        {posteriores.map((r) => (
                            <li key={r.id}>
                                {formatDate(r.fecha)}: {formatCurrency(r.monto, r.moneda)}
                                {r.pendiente && ' (sin pagar)'}
                                {r.impedimentoRetiro && ` · ${r.impedimentoRetiro}`}
                            </li>
                        ))}
                    </ul>
                    {desactivarYQuitar ? (
                        <p>Si conservás los cargos, siguen contando. El retiro conserva una copia en el historial.</p>
                    ) : (
                        <p>Se conservan y siguen contando. {datos.dondeGestionarlos}</p>
                    )}
                    {posteriores.some((r) => r.pendiente) && (
                        <p>
                            Los que están sin pagar siguen pendientes. Si no hay que pagarlos, descartalos desde
                            «Registrar pago».
                        </p>
                    )}
                </div>
            )}

            {anteriores.length > 0 && (
                <div className="text-xs text-muted-foreground">
                    <p className="font-medium">Desactivaciones anteriores</p>
                    <ul className="list-disc pl-5">
                        {anteriores.map((p) => (
                            <li key={`${p.desde}-${p.hasta}`}>
                                Desde el {formatDate(p.desde)}, reactivado el {formatDate(p.hasta!)}
                            </li>
                        ))}
                    </ul>
                </div>
            )}

            <Button type="button" className="w-full" disabled={isPending || error !== null} onClick={() => guardar()}>
                {isPending
                    ? 'Guardando...'
                    : reactiva
                      ? 'Reactivar'
                      : posteriores
                        ? desactivarYQuitar ? 'Desactivar y Conservar Cargos' : `Desactivar y conservar esos ${registros}`
                        : 'Desactivar'}
            </Button>
            {posteriores && desactivarYQuitar && (
                <div className="space-y-2">
                    <Label htmlFor="motivoRetiro">Motivo del retiro</Label>
                    <Textarea id="motivoRetiro" value={motivo} maxLength={500}
                        onChange={(event) => setMotivo(event.target.value)} />
                    <Button type="button" variant="destructive" className="w-full"
                        disabled={isPending || error !== null || motivo.trim().length < 3 || posteriores.some((r) => r.impedimentoRetiro)}
                        onClick={() => guardar(true)}>
                        Desactivar y Quitar Cargos
                    </Button>
                </div>
            )}
        </div>
    );
}

/** Botón del listado. Si terminó por su fecha no aparece: primero hay que cambiarla en Editar. */
export function BotonVigencia({ datos }: { datos: DatosVigencia }) {
    const [open, setOpen] = useState(false);
    if (datos.fechaFin && datos.fechaFin < hoyEnArgentina()) return null;
    return (
        <>
            <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
                {datos.estadoEfectivo === 'ACTIVO' ? 'Desactivar' : 'Reactivar'}
            </Button>
            <VigenciaDialog datos={datos} open={open} onOpenChange={setOpen} />
        </>
    );
}

/** Desde cuándo está desactivado y cuándo se reactiva, para el listado. */
export function DetalleVigencia({ estadoEfectivo, periodos }: Pick<Vigencia, 'estadoEfectivo' | 'periodos'>) {
    const enCurso = periodoEnCurso(periodos, hoyEnArgentina());
    if (estadoEfectivo !== 'PAUSADO' || !enCurso) return null;
    return (
        <p className="max-w-32 text-xs whitespace-normal text-muted-foreground">
            Desde el {formatDate(enCurso.desde)}
            {enCurso.hasta && `, se reactiva el ${formatDate(enCurso.hasta)}`}
        </p>
    );
}
