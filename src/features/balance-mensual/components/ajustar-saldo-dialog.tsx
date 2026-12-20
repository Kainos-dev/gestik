'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { parsearImporte } from '@/lib/importe';
import { confirmarSi } from '@/lib/confirmar';
import { crearCandado } from '@/lib/candado';
import { ajustarSaldo } from '../ajustar-saldo';

const CUENTAS = { CUENTA: 'Mercado Pago', CAJA_AHORRO: 'Efectivo', ARQ: 'ARQ', AHORRO: 'Caja de Ahorro' };
type Cuenta = keyof typeof CUENTAS;
type Moneda = 'ARS' | 'USDC';

export function AjustarSaldoDialog({ cuenta, ars, usdc }: { cuenta: Cuenta; ars: number | null; usdc?: number }) {
    const [open, setOpen] = useState(false);
    const [operacionId, setOperacionId] = useState('');
    return (
        <Dialog open={open} onOpenChange={(siguiente) => {
            if (siguiente) setOperacionId(crypto.randomUUID());
            setOpen(siguiente);
        }}>
            <DialogTrigger render={<Button className="m-0.5" type="button" variant="outline" size="sm" disabled={ars === null}>Ajustar Saldo</Button>} />
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>Ajustar Saldo</DialogTitle>
                    <DialogDescription>{CUENTAS[cuenta]}</DialogDescription>
                </DialogHeader>
                {open && operacionId && ars !== null && (
                    <AjustarSaldoForm cuenta={cuenta} ars={ars} usdc={usdc} operacionId={operacionId} onListo={() => setOpen(false)} />
                )}
            </DialogContent>
        </Dialog>
    );
}

export function AjustarSaldoForm({ cuenta, ars, usdc, operacionId, onListo, confirmar }: {
    cuenta: Cuenta; ars: number; usdc?: number; operacionId: string; onListo: () => void; confirmar?: boolean;
}) {
    const router = useRouter();
    const [moneda, setMoneda] = useState<Moneda>('ARS');
    const [saldos, setSaldos] = useState({ ARS: ars, USDC: usdc ?? 0 });
    const [saldoReal, setSaldoReal] = useState('');
    const [motivo, setMotivo] = useState('');
    const [error, setError] = useState('');
    const [pendiente, iniciar] = useTransition();
    const [candado] = useState(crearCandado); // contra el doble toque
    const saldoVisto = saldos[moneda];
    const decimales = moneda === 'USDC' ? 6 : 2;
    const mostrar = new Intl.NumberFormat('es-AR', { maximumFractionDigits: decimales });
    const objetivo = parsearImporte(saldoReal, { decimales });
    const diferencia = objetivo.ok ? objetivo.valor - saldoVisto : null;

    return (
        <form className="space-y-4" onSubmit={(event) => {
            event.preventDefault();
            if (pendiente || !objetivo.ok || motivo.trim().length < 3) return;
            if (!candado.tomar()) return;
            if (!confirmarSi(confirmar, `¿Ajustar ${CUENTAS[cuenta]} a ${mostrar.format(objetivo.valor)} ${moneda}?`)) return candado.soltar();
            iniciar(async () => {
                try {
                    const resultado = await ajustarSaldo({ cuenta, moneda, saldoVisto, saldoReal, motivo, operacionId });
                    if (!resultado.ok) {
                        if (resultado.saldoActual !== undefined) {
                            setSaldos({ ...saldos, [moneda]: resultado.saldoActual });
                        }
                        setError(resultado.error);
                        return;
                    }
                    if (resultado.ajustado) {
                        toast.success('Ajuste de saldo registrado');
                        router.refresh();
                        onListo();
                    } else {
                        setError('El saldo coincide. No hace falta ajustarlo.');
                    }
                } catch {
                    setError('No se pudo confirmar el ajuste. Probá de nuevo.');
                } finally {
                    candado.soltar();
                }
            });
        }}>
            {cuenta === 'ARQ' && (
                <label className="flex items-center gap-2 text-sm">
                    Moneda
                    <select className="rounded border bg-background p-1" value={moneda} disabled={pendiente} onChange={(event) => {
                        setMoneda(event.target.value === 'USDC' ? 'USDC' : 'ARS');
                        setSaldoReal('');
                        setError('');
                    }}>
                        <option value="ARS">ARS</option>
                        <option value="USDC">USDC</option>
                    </select>
                </label>
            )}
            <p>Saldo en Gestik <strong>{mostrar.format(saldoVisto)} {moneda}</strong></p>
            <div className="space-y-2">
                <Label htmlFor="saldoReal">Saldo Real ({moneda})</Label>
                <Input id="saldoReal" inputMode="decimal" autoComplete="off" required disabled={pendiente}
                    value={saldoReal} onChange={(event) => { setSaldoReal(event.target.value); setError(''); }} />
            </div>
            <div className="space-y-2">
                <Label htmlFor="motivoAjuste">Motivo del Ajuste</Label>
                <Textarea id="motivoAjuste" value={motivo} required minLength={3} maxLength={500} disabled={pendiente}
                    onChange={(event) => setMotivo(event.target.value)} />
            </div>
            {diferencia !== null && <p aria-live="polite">Diferencia <strong>{diferencia > 0 ? '+' : ''}{mostrar.format(diferencia)} {moneda}</strong></p>}
            {saldoReal && !objetivo.ok && <p className="text-sm text-red-500">{objetivo.error}</p>}
            {error && <p role="alert" className="text-sm">{error}</p>}
            <Button type="submit" disabled={pendiente || !objetivo.ok || motivo.trim().length < 3}>Confirmar Ajuste</Button>
        </form>
    );
}
