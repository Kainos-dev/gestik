'use client';

import { useState, type ReactNode } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { CATEGORIA_GASTO_LABELS } from '@/lib/constants';
import { formatCurrency } from '@/lib/moneda';
import { cn, formatDate } from '@/lib/utils';
import type { DatosGestion } from '../gestion';
import {
    agrupar,
    conversionesDelPeriodo,
    enPesos,
    periodoAnterior,
    periodoDe,
    primerosDias,
    resumir,
    serieMensual,
    sumarMeses,
    variacion,
    type Grupo,
    type PorMoneda,
    type Total,
} from '../resumen';
import { EvolucionChart } from './evolucion-chart';
import { COLORES, nombreMes, pesos, textoPorMoneda } from './formato';

const RANGOS = [1, 3, 6, 12] as const;
type Rango = (typeof RANGOS)[number];
const MESES_MINIMOS_DE_SERIE = 6;

const ars = pesos;
const cotizacion = (valor: number) => formatCurrency(valor, 'ARS');

function Tarjeta({
    titulo,
    descripcion,
    className,
    children,
}: {
    titulo: string;
    descripcion?: ReactNode;
    className?: string;
    children: ReactNode;
}) {
    return (
        <Card size="sm" className={cn('min-w-0 gap-3', className)}>
            <CardHeader>
                <CardTitle>{titulo}</CardTitle>
                {descripcion && <CardDescription className="text-xs">{descripcion}</CardDescription>}
            </CardHeader>
            <CardContent>{children}</CardContent>
        </Card>
    );
}

function Indicador({ titulo, valor, children }: { titulo: string; valor: string; children?: ReactNode }) {
    return (
        <Card size="sm" className="min-w-0 gap-1">
            <CardContent className="space-y-0.5">
                <h2 className="text-xs text-muted-foreground">{titulo}</h2>
                <p className="text-xl font-semibold sm:text-2xl">{valor}</p>
                <div className="space-y-0.5 text-xs text-muted-foreground">{children}</div>
            </CardContent>
        </Card>
    );
}

/** Variación contra el período anterior. El color dice si es bueno o malo, no si sube. */
function Variacion({ valor, subirEsBueno, contra }: { valor: number | null; subirEsBueno: boolean; contra: string }) {
    if (valor === null) return <p>Sin un período comparable</p>;
    const color = valor === 0 ? '' : valor > 0 === subirEsBueno ? 'text-emerald-400' : 'text-red-400';
    return (
        <p>
            <span className={cn('font-medium', color)}>
                {valor > 0 ? '▲ +' : valor < 0 ? '▼ ' : ''}
                {valor}%
            </span>{' '}
            vs. {contra}
        </p>
    );
}

function SinConvertir({ total }: { total: Total | null }) {
    if (!total || total.usdSinConvertir === 0) return null;
    return <p className="text-amber-500">Faltan {formatCurrency(total.usdSinConvertir, 'USD')} sin cotización</p>;
}

function Leyenda({ items }: { items: { color: string; nombre: string }[] }) {
    return (
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            {items.map((i) => (
                <span key={i.nombre} className="flex items-center gap-1.5">
                    <span className="size-2.5 rounded-sm" style={{ background: i.color }} />
                    {i.nombre}
                </span>
            ))}
        </div>
    );
}

function Barra({ valor, maximo, color }: { valor: number; maximo: number; color: string }) {
    return (
        <div
            className="h-2.5 rounded-r"
            style={{ width: `${maximo > 0 ? Math.max(0, (valor / maximo) * 100) : 0}%`, background: color }}
        />
    );
}

function Distribucion({ grupos, color, vacio }: { grupos: Grupo[]; color: string; vacio: string }) {
    if (grupos.length === 0) return <p className="py-6 text-center text-sm text-muted-foreground">{vacio}</p>;
    const total = grupos.reduce((suma, g) => suma + g.total.ars, 0);
    const maximo = Math.max(...grupos.map((g) => g.total.ars));
    return (
        <ul className="space-y-2.5">
            {grupos.map((g) => (
                <li key={g.grupo} className="space-y-1">
                    <div className="flex items-baseline justify-between gap-3">
                        <span className="truncate">{g.nombre}</span>
                        <span className="whitespace-nowrap tabular-nums">
                            {ars(g.total.ars)}{' '}
                            <span className="text-xs text-muted-foreground">
                                {total > 0 ? Math.round((g.total.ars / total) * 100) : 0}%
                            </span>
                        </span>
                    </div>
                    <Barra valor={g.total.ars} maximo={maximo} color={color} />
                </li>
            ))}
        </ul>
    );
}

function Senal({ nombre, valor, children }: { nombre: string; valor: string; children?: ReactNode }) {
    return (
        <li className="flex items-start justify-between gap-3 border-b py-2 first:pt-0 last:border-0 last:pb-0">
            <div className="min-w-0">
                <p>{nombre}</p>
                <div className="text-xs text-muted-foreground">{children}</div>
            </div>
            <span className="text-right font-semibold">{valor}</span>
        </li>
    );
}

export function GestionDashboard({ datos }: { datos: DatosGestion }) {
    const { hoy, movimientos, blue, cripto, porCobrar, proyeccion } = datos;
    const mesActual = hoy.slice(0, 7);
    const [mes, setMes] = useState(mesActual);
    const [rango, setRango] = useState<Rango>(1);

    // ─── Período elegido ────────────────────────────────────────────────────
    const primeros = primerosDias(movimientos);
    const primerMes =
        [primeros.INGRESO, primeros.GASTO].filter((dia) => dia !== undefined).sort()[0]?.slice(0, 7) ?? mesActual;
    const meses: string[] = [];
    for (let m = mesActual; m >= primerMes; m = sumarMeses(m, -1)) meses.push(m);

    const periodo = periodoDe(mes, rango, hoy);
    const anterior = periodoAnterior(mes, rango, hoy);
    const resumen = resumir(movimientos, periodo, primeros);
    const previo = resumir(movimientos, anterior, primeros);
    const contra = `${formatDate(anterior.desde)} al ${formatDate(anterior.hasta)}`;

    // Sólo se compara si los dos períodos tienen los datos completos.
    const comparaIngresos = !resumen.ingresosIncompletos && !previo.ingresosIncompletos;
    const comparaGastos = !resumen.gastosIncompletos && !previo.gastosIncompletos;

    const categorias = agrupar(movimientos, 'GASTO', periodo).map((g) => ({
        ...g,
        nombre: CATEGORIA_GASTO_LABELS[g.grupo] ?? g.grupo,
    }));
    const clientes = agrupar(movimientos, 'INGRESO', periodo);
    const extraordinarios = agrupar(movimientos, 'EXTRAORDINARIO', periodo);
    const serie = serieMensual(movimientos, mes, Math.max(rango, MESES_MINIMOS_DE_SERIE), hoy);
    const conversiones = conversionesDelPeriodo(movimientos, periodo);
    const nombrePeriodo =
        rango === 1 ? nombreMes(mes) : `${nombreMes(sumarMeses(mes, 1 - rango))} a ${nombreMes(mes)}`;

    // ─── Situación de hoy (no depende del período) ──────────────────────────
    const conBlue = (monto: PorMoneda) => {
        const total = enPesos(monto, blue?.venta ?? null);
        return total === null ? textoPorMoneda(monto) : ars(total);
    };
    const totalPorCobrar: PorMoneda = {
        ARS: porCobrar.vencido.ARS + porCobrar.porVencer.ARS,
        USD: porCobrar.vencido.USD + porCobrar.porVencer.USD,
    };
    const meses3 = proyeccion.map((p) => ({
        ...p,
        // Lo contratado se estima con el blue; los gastos fijos en dólares, con el
        // cripto, igual que la tarjeta Gastos Fijos.
        contratadoArs: enPesos(p.contratado, blue?.venta ?? null),
        gastosArs: enPesos(p.gastosFijos, cripto?.venta ?? null),
    }));
    const maximoProyeccion = Math.max(0, ...meses3.flatMap((m) => [m.contratadoArs ?? 0, m.gastosArs ?? 0]));
    const principal = clientes[0];
    const haySinPagar = datos.gastosSinPagar.ARS > 0 || datos.gastosSinPagar.USD > 0;

    return (
        <div className="space-y-3">
            <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                    <h1 className="text-2xl font-semibold">Gestión General</h1>
                    <p className="text-xs text-muted-foreground">
                        En pesos. Los dólares se convierten con el blue venta de su día; los que ARQ pagó con pesos,
                        con su cripto venta.
                    </p>
                </div>
                <div className="flex w-full flex-wrap gap-2 sm:w-auto">
                    <Select value={mes} onValueChange={(valor) => valor && setMes(valor)}>
                        <SelectTrigger aria-label="Mes final del análisis" className="w-full sm:w-48">
                            <SelectValue>{(valor: string) => nombreMes(valor)}</SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                            {meses.map((m) => (
                                <SelectItem key={m} value={m}>
                                    {nombreMes(m)}
                                    {m === mesActual && ' (en curso)'}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                    <div
                        role="group"
                        aria-label="Rango del análisis"
                        className="inline-flex w-full rounded-md border p-0.5 sm:w-auto"
                    >
                        {RANGOS.map((r) => (
                            <Button
                                key={r}
                                type="button"
                                size="sm"
                                variant={rango === r ? 'default' : 'ghost'}
                                aria-pressed={rango === r}
                                className="flex-1 px-2 sm:flex-none sm:px-3"
                                onClick={() => setRango(r)}
                            >
                                {r === 1 ? '1 Mes' : `${r} Meses`}
                            </Button>
                        ))}
                    </div>
                </div>
            </div>

            <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
                <Indicador titulo="Ingresos Cobrados" valor={resumen.ingresos ? ars(resumen.ingresos.ars) : 'Sin datos'}>
                    <Variacion
                        valor={comparaIngresos ? variacion(resumen.ingresos?.ars, previo.ingresos?.ars) : null}
                        subirEsBueno
                        contra={contra}
                    />
                    <SinConvertir total={resumen.ingresos} />
                </Indicador>
                <Indicador titulo="Gastos Registrados" valor={resumen.gastos ? ars(resumen.gastos.ars) : 'Sin datos'}>
                    <Variacion
                        valor={comparaGastos ? variacion(resumen.gastos?.ars, previo.gastos?.ars) : null}
                        subirEsBueno={false}
                        contra={contra}
                    />
                    {resumen.automaticos.ars > 0 && (
                        <p title="Gestik los registra en su fecha, pero no puede confirmar que el proveedor los haya cobrado.">
                            {ars(resumen.automaticos.ars)} automáticos, sin confirmar
                        </p>
                    )}
                    {haySinPagar && (
                        <p className="text-amber-500">
                            Sin pagar hoy: {textoPorMoneda(datos.gastosSinPagar)} (no incluido)
                        </p>
                    )}
                    <SinConvertir total={resumen.gastos} />
                </Indicador>
                <Indicador
                    titulo="Resultado Operativo"
                    valor={resumen.resultado === null ? 'Sin datos' : ars(resumen.resultado)}
                >
                    <p>Ingresos − gastos, antes de sueldos. No incluye ingresos extraordinarios.</p>
                    {resumen.extraordinarios.ars > 0 && resumen.flujoReal !== null && (
                        <p>
                            Flujo real con extraordinarios:{' '}
                            <span className="font-medium text-foreground">{ars(resumen.flujoReal)}</span>
                        </p>
                    )}
                    {resumen.despuesDeDevoluciones !== null && (
                        <p>
                            Después de devoluciones:{' '}
                            <span
                                className={cn(
                                    'font-medium',
                                    resumen.despuesDeDevoluciones < 0 ? 'text-red-400' : 'text-foreground'
                                )}
                            >
                                {ars(resumen.despuesDeDevoluciones)}
                            </span>
                        </p>
                    )}
                    {resumen.resultado !== null && resumen.gastosIncompletos && primeros.GASTO && (
                        <p className="text-amber-500">
                            Incompleto: el primer gasto cargado es del {formatDate(primeros.GASTO)}
                        </p>
                    )}
                </Indicador>
                <Indicador titulo="Pendiente de Cobro Hoy" valor={conBlue(totalPorCobrar)}>
                    <p>
                        <span className={porCobrar.vencido.ARS || porCobrar.vencido.USD ? 'text-red-400' : ''}>
                            Vencido: {textoPorMoneda(porCobrar.vencido)}
                        </span>
                    </p>
                    <p>Por vencer: {textoPorMoneda(porCobrar.porVencer)}</p>
                    {totalPorCobrar.USD > 0 && (
                        <p>
                            {blue
                                ? `Dólares a ${cotizacion(blue.venta)} (blue venta del ${formatDate(blue.fecha)})`
                                : 'Sin cotización: los dólares no se convierten'}
                        </p>
                    )}
                </Indicador>
            </div>

            <div className="grid gap-3 xl:grid-cols-3">
                <Tarjeta
                    titulo="Evolución Mensual"
                    descripcion={`${serie.length === 1 ? 'El mes elegido' : `${serie.length} meses hasta ${nombreMes(mes)}`}. Incluye sólo lo cobrado y lo pagado.${serie.some((m) => m.enCurso) ? ' * Mes en curso.' : ''}`}
                    className="xl:col-span-2"
                >
                    <Leyenda
                        items={[
                            { color: COLORES.ingresos, nombre: 'Ingresos cobrados' },
                            { color: COLORES.gastos, nombre: 'Gastos' },
                            { color: COLORES.devoluciones, nombre: 'Devoluciones a integrantes' },
                        ]}
                    />
                    <EvolucionChart serie={serie} />
                </Tarjeta>
                <Tarjeta titulo="Gastos por Categoría" descripcion={`${nombrePeriodo}. No incluye devoluciones.`}>
                    <Distribucion grupos={categorias} color={COLORES.gastos} vacio="No hay gastos en este período." />
                </Tarjeta>
            </div>

            <div className="grid gap-3 lg:grid-cols-3">
                <Tarjeta titulo="Ingresos por Cliente" descripcion={`${nombrePeriodo}. Lo que entró de cada cliente.`}>
                    <Distribucion grupos={clientes} color={COLORES.ingresos} vacio="No hay ingresos en este período." />
                </Tarjeta>

                <Tarjeta
                    titulo="Ingresos Extraordinarios"
                    descripcion={`${nombrePeriodo}. Dinero que volvió o se cobró fuera de los servicios (${ars(resumen.extraordinarios.ars)}). No suma a la facturación ni al resultado operativo.`}
                >
                    <Distribucion grupos={extraordinarios} color={COLORES.ingresos} vacio="No se cobró ningún ingreso extraordinario en este período." />
                </Tarjeta>

                <Tarjeta
                    titulo="Próximos 3 Meses"
                    descripcion="Lo contratado y los gastos fijos programados. No predice cuándo se cobra."
                >
                    <Leyenda
                        items={[
                            { color: COLORES.ingresos, nombre: 'Contratado' },
                            { color: COLORES.gastos, nombre: 'Gastos fijos' },
                        ]}
                    />
                    <ul className="mt-3 space-y-3">
                        {meses3.map((m) => (
                            <li key={m.mes} className="space-y-1">
                                <div className="flex items-baseline justify-between gap-2">
                                    <span>{nombreMes(m.mes)}</span>
                                    <span className="text-right text-xs tabular-nums">
                                        {m.contratadoArs === null ? textoPorMoneda(m.contratado) : ars(m.contratadoArs)}
                                        <span className="text-muted-foreground">
                                            {' · '}
                                            {m.gastosArs === null ? textoPorMoneda(m.gastosFijos) : ars(m.gastosArs)}
                                        </span>
                                    </span>
                                </div>
                                <Barra valor={m.contratadoArs ?? 0} maximo={maximoProyeccion} color={COLORES.ingresos} />
                                <Barra valor={m.gastosArs ?? 0} maximo={maximoProyeccion} color={COLORES.gastos} />
                                {(m.contratado.USD > 0 || m.gastosFijos.USD > 0) && (
                                    <p className="text-xs text-muted-foreground">
                                        Incluye {formatCurrency(m.contratado.USD, 'USD')} contratados y{' '}
                                        {formatCurrency(m.gastosFijos.USD, 'USD')} de gastos
                                    </p>
                                )}
                            </li>
                        ))}
                    </ul>
                    <p className="mt-3 text-xs text-muted-foreground">
                        Estimado de hoy: contratado a {blue ? cotizacion(blue.venta) : 'sin cotización'} (blue venta) y gastos
                        a {cripto ? cotizacion(cripto.venta) : 'sin cotización'} (cripto venta, como en Gastos Fijos
                        {cripto?.desactualizada && '; desactualizado'}).
                    </p>
                </Tarjeta>

                <Tarjeta titulo="Señales del Negocio">
                    <ul>
                        <Senal nombre="Ingreso mensual recurrente" valor={textoPorMoneda(datos.recurrente)}>
                            Servicios mensuales activos, hoy
                        </Senal>
                        <Senal
                            nombre="Cliente principal"
                            valor={
                                principal && resumen.ingresos && resumen.ingresos.ars > 0
                                    ? `${Math.round((principal.total.ars / resumen.ingresos.ars) * 100)}%`
                                    : '—'
                            }
                        >
                            {principal ? `${principal.nombre}, de lo cobrado en el período` : 'Sin ingresos en el período'}
                        </Senal>
                        <Senal nombre="Contratos por terminar" valor={String(datos.contratosPorTerminar.length)}>
                            {datos.contratosPorTerminar.length === 0
                                ? 'Ninguno en los próximos 90 días'
                                : datos.contratosPorTerminar.map((c) => (
                                      <p key={c.id}>
                                          {c.cliente}: {formatCurrency(c.precio, c.moneda)}, el {formatDate(c.fechaFin)}
                                      </p>
                                  ))}
                        </Senal>
                        <Senal nombre="Deuda con integrantes" valor={textoPorMoneda(datos.deudaConIntegrantes)}>
                            Lo que falta devolver hoy
                        </Senal>
                    </ul>
                </Tarjeta>
            </div>

            <Tarjeta
                titulo="Comparación entre Meses"
                descripcion="Facturado son los cargos que vencen en el mes completo, se hayan cobrado o no: no se suma a los ingresos."
            >
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead>Mes</TableHead>
                            {['Facturado', 'Ingresos Cobrados', 'Gastos', 'Resultado Operativo', 'Devoluciones', 'Después de Devoluciones'].map(
                                (t) => (
                                    <TableHead key={t} className="text-right">
                                        {t}
                                    </TableHead>
                                )
                            )}
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {[...serie].reverse().map((m) => {
                            const notas = [
                                m.enCurso && 'En curso',
                                m.gastos !== null && m.gastosIncompletos && 'Gastos incompletos',
                            ].filter(Boolean);
                            const valores = [
                                m.facturado.ars,
                                m.ingresos?.ars ?? null,
                                m.gastos?.ars ?? null,
                                m.resultado,
                                m.devoluciones.ars,
                                m.despuesDeDevoluciones,
                            ];
                            return (
                                <TableRow key={m.mes}>
                                    <TableCell>
                                        {nombreMes(m.mes)}
                                        {notas.length > 0 && (
                                            <p className="text-xs text-muted-foreground">{notas.join(' · ')}</p>
                                        )}
                                    </TableCell>
                                    {valores.map((valor, i) => (
                                        <TableCell
                                            key={i}
                                            className={cn(
                                                'text-right tabular-nums',
                                                valor === null && 'text-muted-foreground',
                                                valor !== null && valor < 0 && 'text-red-400'
                                            )}
                                        >
                                            {valor === null ? 'Sin datos' : ars(valor)}
                                        </TableCell>
                                    ))}
                                </TableRow>
                            );
                        })}
                    </TableBody>
                </Table>
            </Tarjeta>

            <Tarjeta titulo="Cómo se Calcula" descripcion={nombrePeriodo}>
                <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
                    <li>
                        No son ingresos ni gastos: transferencias entre cuentas, ingresos y retiros manuales, saldos
                        iniciales y el reparto mensual. El reparto asigna plata a sueldos, pero no prueba que se hayan
                        pagado.
                    </li>
                    <li>
                        Las devoluciones a integrantes van aparte porque la compra original la hizo el integrante y no
                        está entre los gastos.
                    </li>
                    {resumen.conversiones.ars > 0 && (
                        <li>
                            Se excluyen {ars(resumen.conversiones.ars)} de devoluciones que fueron un cambio de moneda
                            de deudas, sin pago. Los registros y los saldos de las cuentas no cambian.
                        </li>
                    )}
                    {resumen.aRevisar.ars > 0 && (
                        <li className="text-amber-500">
                            {ars(resumen.aRevisar.ars)} de devoluciones podrían corresponder a gastos que ya están
                            registrados. Falta confirmarlo: siguen incluidas. Si fuera así, el resultado después de
                            devoluciones sería mayor. El resultado operativo no cambia.
                        </li>
                    )}
                </ul>
                {conversiones.length > 0 && (
                    <details className="mt-3 text-xs">
                        <summary className="cursor-pointer font-medium">
                            Dólares convertidos a pesos en el período ({conversiones.length})
                        </summary>
                        <ul className="mt-2 space-y-1 text-muted-foreground">
                            {conversiones.map((m) => (
                                <li key={`${m.concepto}-${m.id}`}>
                                    {formatDate(m.dia)} · {m.nombre}: {formatCurrency(m.monto, 'USD')}{' '}
                                    {m.tipoCambio === null
                                        ? 'sin cotización (no está en el total)'
                                        : `a ${cotizacion(m.tipoCambio)} (${m.cotizacionArq ? 'cripto venta de ARQ, estimada' : 'blue venta'}) = ${ars(m.monto * m.tipoCambio)}`}
                                </li>
                            ))}
                        </ul>
                    </details>
                )}
            </Tarjeta>
        </div>
    );
}
