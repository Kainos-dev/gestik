// src/features/ingresos-extraordinarios/components/convertir-servicio-dialog.tsx
'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ArrowRightLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { DatePicker } from '@/components/shared/date-picker';
import { ORIGEN_FONDOS_LABELS } from '@/lib/constants';
import { formatCurrency, type Moneda } from '@/lib/moneda';
import { dateToSqlDateString, formatDate } from '@/lib/utils';
import {
    CATEGORIAS_INGRESO_EXTRAORDINARIO,
    CATEGORIA_INGRESO_LABELS,
    MODALIDADES_INGRESO,
    MODALIDAD_INGRESO_LABELS,
    type CategoriaIngresoExtraordinario,
    type ModalidadIngreso,
} from '../schema';
import { convertirServicioEnIngreso, previsualizarConversion, type ResultadoPrevia } from '../conversion-actions';

export interface ServicioConvertible {
    id: string;
    nombre: string;
    clienteNombre: string;
    moneda: Moneda;
}

const aFecha = (iso: string) => (iso ? new Date(`${iso}T00:00:00Z`) : undefined);

export function ConvertirServicioDialog({ servicios }: { servicios: ServicioConvertible[] }) {
    const router = useRouter();
    const [open, setOpen] = useState(false);
    const [servicioId, setServicioId] = useState('');
    const [modalidad, setModalidad] = useState<ModalidadIngreso>('CUOTAS');
    const [categoria, setCategoria] = useState<CategoriaIngresoExtraordinario>('VENTA_EQUIPAMIENTO');
    const [persona, setPersona] = useState('');
    const [concepto, setConcepto] = useState('');
    const [montoRestante, setMontoRestante] = useState('');
    const [cuotasRestantes, setCuotasRestantes] = useState('');
    const [fechaPrimeraCuota, setFechaPrimeraCuota] = useState('');
    const [fechaVencimiento, setFechaVencimiento] = useState('');
    const [totalAcordado, setTotalAcordado] = useState('');
    const [cuotasAcordadas, setCuotasAcordadas] = useState('');
    const [previa, setPrevia] = useState<ResultadoPrevia | null>(null);
    const [isPending, startTransition] = useTransition();

    const servicio = servicios.find((s) => s.id === servicioId);
    const datos = () => ({ servicioId, modalidad, categoria, persona, concepto, montoRestante, cuotasRestantes, fechaPrimeraCuota, fechaVencimiento, totalAcordado, cuotasAcordadas });

    function reiniciar() {
        setServicioId('');
        setModalidad('CUOTAS');
        setCategoria('VENTA_EQUIPAMIENTO');
        setPersona('');
        setConcepto('');
        setMontoRestante('');
        setCuotasRestantes('');
        setFechaPrimeraCuota('');
        setFechaVencimiento('');
        setTotalAcordado('');
        setCuotasAcordadas('');
        setPrevia(null);
    }

    function elegirServicio(id: string) {
        setServicioId(id);
        const s = servicios.find((x) => x.id === id);
        if (s) {
            setPersona(s.clienteNombre);
            setConcepto(s.nombre);
        }
        setPrevia(null);
    }

    // Cualquier cambio invalida la vista previa: se confirma sólo lo que se vio.
    const cambia = <T,>(set: (v: T) => void) => (v: T) => { set(v); setPrevia(null); };

    function verPrevia() {
        startTransition(async () => {
            try {
                setPrevia(await previsualizarConversion(datos()));
            } catch (error) {
                console.error(error);
                toast.error('No se pudo calcular la vista previa');
            }
        });
    }

    function confirmar() {
        if (!previa?.ok) return;
        startTransition(async () => {
            try {
                const resultado = await convertirServicioEnIngreso(datos());
                if (!resultado.ok) {
                    toast.error(resultado.error);
                    return;
                }
                toast.success('Servicio convertido en ingreso extraordinario. Los saldos no cambiaron.');
                setOpen(false);
                router.refresh();
            } catch (error) {
                console.error(error);
                toast.error('Ocurrió un error al convertir el servicio');
            }
        });
    }

    return (
        <Dialog open={open} onOpenChange={(abierto) => { if (abierto) reiniciar(); setOpen(abierto); }}>
            <DialogTrigger render={<Button variant="outline"><ArrowRightLeft className="mr-1 h-4 w-4" />Convertir en Ingreso Extraordinario</Button>} />
            <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
                <DialogHeader>
                    <DialogTitle>Convertir Servicio en Ingreso Extraordinario</DialogTitle>
                    <DialogDescription>
                        Conserva lo ya cobrado (fechas, cuentas, monedas y cotizaciones) y los cargos ya generados, así los
                        saldos no cambian. Después podés eliminar al cliente sin afectar este ingreso.
                    </DialogDescription>
                </DialogHeader>

                <div className="space-y-4">
                    <div className="space-y-1.5">
                        <Label htmlFor="conv-servicio">Servicio *</Label>
                        <Select value={servicioId} onValueChange={(v) => elegirServicio(v ?? '')}>
                            <SelectTrigger id="conv-servicio" className="w-full">
                                <SelectValue placeholder="Elegir servicio">
                                    {(value: string) => {
                                        const s = servicios.find((x) => x.id === value);
                                        return s ? `${s.clienteNombre} · ${s.nombre} (${s.moneda})` : 'Elegir servicio';
                                    }}
                                </SelectValue>
                            </SelectTrigger>
                            <SelectContent>
                                {servicios.map((s) => (
                                    <SelectItem key={s.id} value={s.id}>{s.clienteNombre} · {s.nombre} ({s.moneda})</SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </div>

                    {servicio && (
                        <>
                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                <div className="space-y-1.5">
                                    <Label htmlFor="conv-persona">Persona o entidad *</Label>
                                    <Input id="conv-persona" value={persona} autoComplete="off" onChange={(e) => cambia(setPersona)(e.target.value)} />
                                </div>
                                <div className="space-y-1.5">
                                    <Label htmlFor="conv-concepto">Concepto *</Label>
                                    <Input id="conv-concepto" value={concepto} autoComplete="off" onChange={(e) => cambia(setConcepto)(e.target.value)} />
                                </div>
                                <div className="space-y-1.5">
                                    <Label htmlFor="conv-categoria">Categoría *</Label>
                                    <Select value={categoria} onValueChange={(v) => cambia(setCategoria)(v as CategoriaIngresoExtraordinario)}>
                                        <SelectTrigger id="conv-categoria" className="w-full">
                                            <SelectValue>{(v: string) => CATEGORIA_INGRESO_LABELS[v as CategoriaIngresoExtraordinario] ?? 'Elegir'}</SelectValue>
                                        </SelectTrigger>
                                        <SelectContent>
                                            {CATEGORIAS_INGRESO_EXTRAORDINARIO.map((c) => <SelectItem key={c} value={c}>{CATEGORIA_INGRESO_LABELS[c]}</SelectItem>)}
                                        </SelectContent>
                                    </Select>
                                </div>
                                <div className="space-y-1.5">
                                    <Label htmlFor="conv-modalidad">Modalidad *</Label>
                                    <Select value={modalidad} onValueChange={(v) => cambia(setModalidad)(v as ModalidadIngreso)}>
                                        <SelectTrigger id="conv-modalidad" className="w-full">
                                            <SelectValue>{(v: string) => MODALIDAD_INGRESO_LABELS[v as ModalidadIngreso] ?? 'Elegir'}</SelectValue>
                                        </SelectTrigger>
                                        <SelectContent>
                                            {MODALIDADES_INGRESO.map((m) => <SelectItem key={m} value={m}>{MODALIDAD_INGRESO_LABELS[m]}</SelectItem>)}
                                        </SelectContent>
                                    </Select>
                                </div>
                            </div>

                            <div className="space-y-1.5">
                                <Label htmlFor="conv-resto">Monto que falta cobrar y todavía no tiene cargo ({servicio.moneda})</Label>
                                <Input id="conv-resto" type="text" inputMode="decimal" autoComplete="off" value={montoRestante}
                                    placeholder="Vacío si ya están todos los cargos" onChange={(e) => cambia(setMontoRestante)(e.target.value)} />
                                <p className="text-xs text-muted-foreground">
                                    Se suma a lo ya facturado. Los cargos pendientes que ya existen se conservan como cuotas.
                                </p>
                            </div>

                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                <div className="space-y-1.5">
                                    <Label htmlFor="conv-total">Total acordado (para comprobar)</Label>
                                    <Input id="conv-total" type="text" inputMode="decimal" autoComplete="off" value={totalAcordado}
                                        placeholder="Opcional" onChange={(e) => cambia(setTotalAcordado)(e.target.value)} />
                                </div>
                                {modalidad === 'CUOTAS' && (
                                    <div className="space-y-1.5">
                                        <Label htmlFor="conv-cuotas-total">Cuotas acordadas en total (para comprobar)</Label>
                                        <Input id="conv-cuotas-total" type="text" inputMode="numeric" autoComplete="off" value={cuotasAcordadas}
                                            placeholder="Ej: 12" onChange={(e) => cambia(setCuotasAcordadas)(e.target.value)} />
                                    </div>
                                )}
                            </div>

                            {modalidad === 'CUOTAS' && (
                                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                    <div className="space-y-1.5">
                                        <Label htmlFor="conv-cuotas">Cuotas que faltan</Label>
                                        <Input id="conv-cuotas" type="text" inputMode="numeric" autoComplete="off" value={cuotasRestantes}
                                            onChange={(e) => cambia(setCuotasRestantes)(e.target.value)} />
                                    </div>
                                    <div className="space-y-1.5">
                                        <Label>Fecha de la primera cuota que falta</Label>
                                        <DatePicker value={aFecha(fechaPrimeraCuota)} onChange={(d) => cambia(setFechaPrimeraCuota)(d ? dateToSqlDateString(d) : '')} />
                                    </div>
                                </div>
                            )}
                            {modalidad === 'PAGO_UNICO' && (
                                <div className="space-y-1.5">
                                    <Label>Fecha de vencimiento</Label>
                                    <DatePicker value={aFecha(fechaVencimiento)} onChange={(d) => cambia(setFechaVencimiento)(d ? dateToSqlDateString(d) : '')} />
                                </div>
                            )}
                        </>
                    )}

                    {previa && !previa.ok && <p className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800">{previa.error}</p>}

                    {previa?.ok && (
                        <div className="space-y-3 rounded-md border p-3 text-sm">
                            <p className="font-medium">Vista previa</p>
                            <p>{previa.servicio.clienteNombre} · {previa.servicio.nombre}</p>
                            <ul className="space-y-0.5 rounded border bg-muted/30 p-2 text-xs">
                                <li>Cargos ya generados: {previa.plan.desglose.cargos} por {formatCurrency(previa.plan.desglose.facturado, previa.plan.moneda)}</li>
                                <li>Ya cobrado: {formatCurrency(previa.plan.desglose.cobrado, previa.plan.moneda)}</li>
                                <li>Pendiente de esos cargos: {formatCurrency(previa.plan.desglose.pendienteDeCargos, previa.plan.moneda)}</li>
                                <li>Falta programar (cuotas nuevas): {formatCurrency(previa.plan.desglose.aProgramar, previa.plan.moneda)}</li>
                                <li className="font-medium">
                                    Total del ingreso: {formatCurrency(previa.plan.total, previa.plan.moneda)} en {previa.plan.cuotas.length} cuotas
                                    {previa.plan.cuotas.length > 0 && ` (${previa.plan.desglose.cuotasExistentes} existentes + ${previa.plan.desglose.cuotasNuevas} nuevas)`}
                                    {' · '}pendiente {formatCurrency(previa.plan.restante, previa.plan.moneda)}
                                </li>
                            </ul>
                            {previa.plan.cuotas.length > 0 && (
                                <table className="w-full text-xs">
                                    <thead className="text-left text-muted-foreground">
                                        <tr><th className="py-1">Cuota</th><th>Vence</th><th className="text-right">Importe</th><th className="text-right">Cubierto</th><th>Origen</th></tr>
                                    </thead>
                                    <tbody>
                                        {previa.plan.cuotas.map((c) => (
                                            <tr key={c.numero} className="border-t">
                                                <td className="py-1">{c.numero}</td>
                                                <td>{formatDate(c.fecha)}</td>
                                                <td className="text-right tabular-nums">{formatCurrency(c.monto, previa.plan.moneda)}</td>
                                                <td className="text-right tabular-nums">{formatCurrency(c.cubierto, previa.plan.moneda)}</td>
                                                <td>{c.origen === 'CARGO' ? 'Cargo existente' : 'Nueva'}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            )}
                            {previa.plan.cobros.length > 0 && (
                                <div>
                                    <p className="mb-1 text-xs text-muted-foreground">Cobros que se conservan (misma fecha, cuenta y cotización):</p>
                                    <ul className="space-y-0.5 text-xs">
                                        {previa.plan.cobros.map((c) => (
                                            <li key={c.pagoId}>
                                                {formatDate(c.fecha)} · {formatCurrency(c.monto, c.moneda)}
                                                {c.montoRecibido !== null && c.monedaRecibida && ` (recibido ${formatCurrency(c.montoRecibido, c.monedaRecibida)})`}
                                                {' → '}{ORIGEN_FONDOS_LABELS[c.cuentaDestino] ?? c.cuentaDestino}
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                            )}
                            {previa.plan.avisos.map((a) => <p key={a} className="text-xs text-amber-600">{a}</p>)}
                            <p className="text-xs text-muted-foreground">
                                Las cuentas conservan exactamente el mismo dinero. El servicio y sus cargos dejan de contarse como servicio
                                (no se cuenta dos veces) y el cron no le genera más cargos.
                            </p>
                        </div>
                    )}

                    <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                        <Button variant="outline" onClick={() => setOpen(false)} disabled={isPending}>Cancelar</Button>
                        <Button variant="outline" onClick={verPrevia} disabled={isPending || !servicio}>{isPending && !previa ? 'Calculando...' : 'Ver Vista Previa'}</Button>
                        <Button onClick={confirmar} disabled={isPending || !previa?.ok}>{isPending && previa?.ok ? 'Convirtiendo...' : 'Confirmar Conversión'}</Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}
