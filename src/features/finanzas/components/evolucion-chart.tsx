'use client';

import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { MesDeSerie } from '../resumen';
import { COLORES, nombreMes, pesos as enteros } from './formato';

const CARD = 'oklch(0.284 0.004 106.6)'; // el fondo de la tarjeta, para separar los tramos

function compacto(valor: number): string {
    if (Math.abs(valor) >= 1_000_000) return `${(valor / 1_000_000).toLocaleString('es-AR')} M`;
    if (Math.abs(valor) >= 1_000) return `${(valor / 1_000).toLocaleString('es-AR')} mil`;
    return String(valor);
}

function Detalle({ active, payload }: { active?: boolean; payload?: readonly { payload?: { origen: MesDeSerie } }[] }) {
    const mes = payload?.[0]?.payload?.origen;
    if (!active || !mes) return null;
    const pesos = (valor: number | null | undefined) => (valor == null ? 'Sin datos' : enteros(valor));
    const filas = [
        { color: COLORES.ingresos, nombre: 'Ingresos cobrados', valor: pesos(mes.ingresos?.ars) },
        { color: COLORES.gastos, nombre: 'Gastos', valor: pesos(mes.gastos?.ars) },
        { color: COLORES.devoluciones, nombre: 'Devoluciones', valor: pesos(mes.devoluciones.ars) },
        { nombre: 'Resultado operativo', valor: pesos(mes.resultado) },
        { nombre: 'Después de devoluciones', valor: pesos(mes.despuesDeDevoluciones) },
    ];
    return (
        <div className="space-y-1 rounded-lg border bg-background p-2.5 text-xs shadow-md">
            <p className="font-medium">{nombreMes(mes.mes)}{mes.enCurso && ' (en curso)'}</p>
            {filas.map((f) => (
                <div key={f.nombre} className="flex items-center gap-2">
                    <span className="h-0.5 w-3 rounded-full" style={{ background: f.color ?? 'transparent' }} />
                    <span className="font-semibold">{f.valor}</span>
                    <span className="text-muted-foreground">{f.nombre}</span>
                </div>
            ))}
        </div>
    );
}

/** Ingresos al lado de lo que salió (gastos + devoluciones), en un solo eje y en pesos. */
export function EvolucionChart({ serie }: { serie: MesDeSerie[] }) {
    const data = serie.map((origen) => ({
        origen,
        mes: `${nombreMes(origen.mes, 'corto')}${origen.enCurso ? '*' : ''}`,
        ingresos: origen.ingresos?.ars ?? 0,
        gastos: origen.gastos?.ars ?? 0,
        devoluciones: origen.devoluciones.ars,
    }));
    return (
        <ResponsiveContainer width="100%" height={215}>
            <BarChart data={data} barGap={2} margin={{ top: 8, right: 0, bottom: 0, left: 0 }}>
                <CartesianGrid vertical={false} stroke="oklch(1 0 0 / 10%)" />
                <XAxis dataKey="mes" tickLine={false} axisLine={false} fontSize={12} />
                <YAxis tickLine={false} axisLine={false} fontSize={12} width={62} tickFormatter={compacto} />
                <Tooltip content={<Detalle />} cursor={{ fill: 'oklch(1 0 0 / 5%)' }} isAnimationActive={false} />
                {/* Con stackId propio: si no, Recharts dibuja primero la barra apilada. */}
                <Bar dataKey="ingresos" stackId="entradas" fill={COLORES.ingresos} maxBarSize={22} radius={[4, 4, 0, 0]} isAnimationActive={false} />
                <Bar dataKey="gastos" stackId="salidas" fill={COLORES.gastos} maxBarSize={22} isAnimationActive={false} />
                <Bar
                    dataKey="devoluciones"
                    stackId="salidas"
                    fill={COLORES.devoluciones}
                    stroke={CARD}
                    maxBarSize={22}
                    radius={[4, 4, 0, 0]}
                    isAnimationActive={false}
                />
            </BarChart>
        </ResponsiveContainer>
    );
}
