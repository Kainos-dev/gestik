// Cálculos de Gestión General (lógica pura, sin base de datos). Las tarjetas,
// los gráficos y la tabla salen de la misma lista de movimientos, así que no
// pueden mostrar números distintos.
import type { Moneda } from '@/lib/moneda';

/**
 * - INGRESO: lo que entró de verdad (no lo facturado ni lo acreditado).
 * - GASTO: todo lo registrado en "gastos", fijo o suelto, en su fecha de pago.
 * - DEVOLUCION: reposiciones de deuda. Van aparte: sale plata, pero la compra la
 *   había hecho un integrante.
 * - FACTURADO: cargos, por su vencimiento. Nunca se suma a los ingresos.
 * - EXTRAORDINARIO: cobros de ingresos extraordinarios (devoluciones de dinero,
 *   recuperos de préstamos, ventas de equipamiento). Entran al flujo de caja real
 *   cuando se cobran, pero van aparte: no son facturación comercial ni mejoran
 *   el resultado operativo.
 *
 * Los movimientos manuales, las transferencias, los saldos iniciales y los
 * repartos mensuales no son ingresos ni gastos: no entran.
 */
export type Concepto = 'INGRESO' | 'GASTO' | 'DEVOLUCION' | 'FACTURADO' | 'EXTRAORDINARIO';

export interface Movimiento {
    id: string;
    concepto: Concepto;
    dia: string; // "YYYY-MM-DD"
    grupo: string; // id del cliente o categoría del gasto
    nombre: string; // cliente, o descripción del gasto o de la deuda
    color: string | null; // el del cliente
    moneda: Moneda;
    monto: number; // en su moneda
    // Pesos por dólar (blue venta) del día del movimiento; 1 si es en pesos.
    // null = no hay cotización: queda sin convertir, no se inventa.
    tipoCambio: number | null;
    cotizacionArq: boolean; // tipoCambio es el cripto venta con que ARQ habría convertido los pesos, no el blue
    automatico: boolean; // gasto fijo registrado por el sistema, sin confirmación del proveedor
    // Sólo en las devoluciones (ver REPOSICIONES_DE_CONVERSION y REPOSICIONES_A_REVISAR).
    tratamiento: 'NORMAL' | 'CONVERSION' | 'A_REVISAR';
}

export interface Total {
    ars: number; // todo lo que se pudo pasar a pesos
    usd: number; // cuántos dólares hay adentro de "ars"
    usdSinConvertir: number; // dólares que faltan por no tener cotización
}

const centavos = (n: number) => Math.round(n * 100) / 100;

export function totalDe(movimientos: Pick<Movimiento, 'moneda' | 'monto' | 'tipoCambio'>[]): Total {
    const total: Total = { ars: 0, usd: 0, usdSinConvertir: 0 };
    for (const { moneda, monto, tipoCambio } of movimientos) {
        if (moneda === 'ARS') {
            total.ars += monto;
        } else if (tipoCambio === null) {
            total.usdSinConvertir += monto;
        } else {
            total.ars += monto * tipoCambio;
            total.usd += monto;
        }
    }
    return {
        ars: centavos(total.ars),
        usd: centavos(total.usd),
        usdSinConvertir: centavos(total.usdSinConvertir),
    };
}

// ─── Meses y períodos ───────────────────────────────────────────────────────

/** Suma meses a "YYYY-MM". */
export function sumarMeses(mes: string, cantidad: number): string {
    const [anio, numero] = mes.split('-').map(Number);
    return new Date(Date.UTC(anio, numero - 1 + cantidad, 1)).toISOString().slice(0, 7);
}

export function ultimoDiaDelMes(mes: string): string {
    const [anio, numero] = mes.split('-').map(Number);
    return new Date(Date.UTC(anio, numero, 0)).toISOString().slice(0, 10);
}

export interface Periodo {
    desde: string; // "YYYY-MM-DD", inclusive
    hasta: string; // "YYYY-MM-DD", inclusive
}

/** Los "meses" meses que terminan en "mesFinal". El mes en curso llega hasta hoy. */
export function periodoDe(mesFinal: string, meses: number, hoy: string): Periodo {
    const fin = ultimoDiaDelMes(mesFinal);
    return { desde: `${sumarMeses(mesFinal, 1 - meses)}-01`, hasta: fin < hoy ? fin : hoy };
}

/**
 * El período inmediatamente anterior y comparable: la misma cantidad de meses.
 * Si el último está en curso, el anterior también se corta en el mismo día.
 */
export function periodoAnterior(mesFinal: string, meses: number, hoy: string): Periodo {
    const mesAnterior = sumarMeses(mesFinal, -meses);
    const fin = ultimoDiaDelMes(mesAnterior);
    const enCurso = ultimoDiaDelMes(mesFinal) > hoy;
    const mismoDia = `${mesAnterior}-${hoy.slice(8)}`;
    return {
        desde: `${sumarMeses(mesAnterior, 1 - meses)}-01`,
        hasta: enCurso && mismoDia < fin ? mismoDia : fin,
    };
}

const enPeriodo = (movimiento: Movimiento, { desde, hasta }: Periodo) =>
    movimiento.dia >= desde && movimiento.dia <= hasta;

// ─── Resumen ────────────────────────────────────────────────────────────────

/** Primer día con datos de cada concepto: antes de eso no hay "cero", hay "sin datos". */
export function primerosDias(movimientos: Movimiento[]): Partial<Record<Concepto, string>> {
    const primeros: Partial<Record<Concepto, string>> = {};
    for (const { concepto, dia } of movimientos) {
        const primero = primeros[concepto];
        if (!primero || dia < primero) primeros[concepto] = dia;
    }
    return primeros;
}

export interface Resumen {
    ingresos: Total | null; // null = sin datos en ese período
    gastos: Total | null;
    // El período arranca en el primer mes con datos (o antes): puede faltar algo.
    ingresosIncompletos: boolean;
    gastosIncompletos: boolean;
    automaticos: Total; // la parte de los gastos que registró el sistema
    resultado: number | null; // ingresos − gastos, en pesos y antes de sueldos
    extraordinarios: Total; // cobrado de ingresos extraordinarios: no está en ingresos ni en el resultado
    flujoReal: number | null; // resultado + extraordinarios: lo que realmente entró menos lo que salió
    devoluciones: Total; // sin las conversiones de moneda
    aRevisar: Total; // la parte de las devoluciones que podría estar contada dos veces
    conversiones: Total; // lo que se excluyó por ser una conversión sin pago
    despuesDeDevoluciones: number | null;
}

export function resumir(
    movimientos: Movimiento[],
    periodo: Periodo,
    primeros: Partial<Record<Concepto, string>>
): Resumen {
    const del = movimientos.filter((m) => enPeriodo(m, periodo));
    const de = (concepto: Concepto) => del.filter((m) => m.concepto === concepto);
    const sinDatos = (concepto: Concepto) => !primeros[concepto] || periodo.hasta < primeros[concepto];
    const incompleto = (concepto: Concepto) =>
        Boolean(primeros[concepto]) && periodo.desde.slice(0, 7) <= primeros[concepto]!.slice(0, 7);

    const ingresos = sinDatos('INGRESO') ? null : totalDe(de('INGRESO'));
    const gastos = sinDatos('GASTO') ? null : totalDe(de('GASTO'));
    const reposiciones = de('DEVOLUCION');
    const devoluciones = totalDe(reposiciones.filter((m) => m.tratamiento !== 'CONVERSION'));
    // Sin gastos cargados, la diferencia no es un resultado.
    const resultado = ingresos && gastos ? centavos(ingresos.ars - gastos.ars) : null;
    return {
        ingresos,
        gastos,
        ingresosIncompletos: incompleto('INGRESO'),
        gastosIncompletos: incompleto('GASTO'),
        automaticos: totalDe(de('GASTO').filter((m) => m.automatico)),
        resultado,
        extraordinarios: totalDe(de('EXTRAORDINARIO')),
        flujoReal: resultado === null ? null : centavos(resultado + totalDe(de('EXTRAORDINARIO')).ars),
        devoluciones,
        aRevisar: totalDe(reposiciones.filter((m) => m.tratamiento === 'A_REVISAR')),
        conversiones: totalDe(reposiciones.filter((m) => m.tratamiento === 'CONVERSION')),
        despuesDeDevoluciones: resultado === null ? null : centavos(resultado - devoluciones.ars),
    };
}

/** Variación en %, o null si no se puede comparar (faltan datos o la base es 0). */
export function variacion(actual: number | null | undefined, anterior: number | null | undefined): number | null {
    if (actual == null || anterior == null || anterior === 0) return null;
    return Math.round(((actual - anterior) / Math.abs(anterior)) * 100);
}

export interface MesDeSerie extends Resumen {
    mes: string; // "YYYY-MM"
    enCurso: boolean;
    facturado: Total; // cargos que vencen ese mes (el mes completo, aunque esté en curso)
}

/** Un resumen por mes, del más viejo al más nuevo. */
export function serieMensual(movimientos: Movimiento[], mesFinal: string, cantidad: number, hoy: string): MesDeSerie[] {
    const primeros = primerosDias(movimientos);
    const meses = Array.from({ length: cantidad }, (_, i) => sumarMeses(mesFinal, i + 1 - cantidad));
    // No tiene sentido mostrar meses de antes del primer dato.
    const inicio = [primeros.INGRESO, primeros.GASTO].filter((dia) => dia !== undefined).sort()[0]?.slice(0, 7);
    return meses
        .filter((mes) => mes === mesFinal || (inicio !== undefined && mes >= inicio))
        .map((mes) => ({
            ...resumir(movimientos, periodoDe(mes, 1, hoy), primeros),
            mes,
            enCurso: mes === hoy.slice(0, 7),
            facturado: totalDe(movimientos.filter((m) => m.concepto === 'FACTURADO' && m.dia.startsWith(mes))),
        }));
}

export interface Grupo {
    grupo: string;
    nombre: string;
    color: string | null;
    total: Total;
}

/** Ingresos por cliente o gastos por categoría, de mayor a menor. */
export function agrupar(movimientos: Movimiento[], concepto: 'INGRESO' | 'GASTO' | 'EXTRAORDINARIO', periodo: Periodo): Grupo[] {
    const grupos = new Map<string, Movimiento[]>();
    for (const m of movimientos) {
        if (m.concepto !== concepto || !enPeriodo(m, periodo)) continue;
        grupos.set(m.grupo, [...(grupos.get(m.grupo) ?? []), m]);
    }
    return [...grupos]
        .map(([grupo, del]) => ({ grupo, nombre: del[0].nombre, color: del[0].color, total: totalDe(del) }))
        .sort((a, b) => b.total.ars - a.total.ars || a.nombre.localeCompare(b.nombre));
}

/** Los movimientos en dólares que se pasaron a pesos en el período, para mostrar con qué cotización. */
export function conversionesDelPeriodo(movimientos: Movimiento[], periodo: Periodo): Movimiento[] {
    return movimientos
        .filter(
            (m) =>
                m.moneda === 'USD' &&
                m.concepto !== 'FACTURADO' &&
                m.tratamiento !== 'CONVERSION' &&
                enPeriodo(m, periodo)
        )
        .sort((a, b) => b.dia.localeCompare(a.dia) || a.id.localeCompare(b.id));
}

// ─── Situación actual y próximos meses ──────────────────────────────────────

export type PorMoneda = Record<Moneda, number>;

export function sumarPorMoneda(filas: { moneda: Moneda; monto: number }[]): PorMoneda {
    const total: PorMoneda = { ARS: 0, USD: 0 };
    for (const { moneda, monto } of filas) total[moneda] = centavos(total[moneda] + monto);
    return total;
}

/** Equivalente en pesos, con "tipoCambio" pesos por dólar. null si hay dólares y falta la cotización. */
export function enPesos({ ARS, USD }: PorMoneda, tipoCambio: number | null): number | null {
    if (USD === 0) return ARS;
    return tipoCambio === null ? null : centavos(ARS + USD * tipoCambio);
}
