// Motor de Avisos (lógica pura, sin base de datos). Los avisos se calculan
// siempre a partir de las obligaciones reales: no hay nada guardado que se
// pueda desactualizar. Lo usan el contador, la pantalla, la sincronización del
// historial y, más adelante, una mensajería.
import { capacidadArqUsd, pesosLibresArq, redondearCapacidad, type SaldoArq } from '@/features/balance-mensual/arq';
import type { DiaDeCuenta } from '@/features/balance-mensual/queries';
import { calcularEstadoCargo, nombreServicio, totalPendientePorServicio } from '@/features/cargos/services';
import type { Cargo } from '@/features/cargos/types';
import type { GastoFijo, OrigenFondos } from '@/features/gastos/types';
import { debitosPendientes, pagosPendientes, sumarDias } from '@/features/gastos/vencimientos';
import { ORIGEN_FONDOS_LABELS } from '@/lib/constants';
import type { CotizacionCripto } from '@/lib/cotizacion-cripto';
import { MONEDAS, formatCurrency, type Moneda } from '@/lib/moneda';
import { dateToSqlDateString, formatDate } from '@/lib/utils';
import type { Aviso, AvisoCobro, AvisoPago, AvisoSaldo, Avisos, ServicioVencido } from './types';

export const DIAS_AVISO_SALDO = 7;
export const DIAS_URGENTE_SALDO = 2;
export const DIAS_DETALLE_SALDO = 30;
export const DIAS_PROXIMOS_PAGOS = 7;
// Con una cotización cripto más vieja que esto no se afirma que ARQ alcanza.
export const DIAS_COTIZACION_VALIDA = 3;

export type MovimientosPorCuenta = Record<OrigenFondos, DiaDeCuenta[] | null>;

export interface DatosAvisos {
    cargos: Cargo[];
    gastosFijos: GastoFijo[];
    movimientos: MovimientosPorCuenta;
    blueVenta: number | null; // sólo para un débito en dólares desde Mercado Pago
    cripto: CotizacionCripto | null; // sólo para ARQ
}

// Los USDC llevan hasta 6 decimales: se redondea para no arrastrar errores.
const redondear = (n: number) => Math.round(n * 1e6) / 1e6;
const centavos = (n: number) => Math.round(n * 100) / 100;

// ─── Cobros vencidos ────────────────────────────────────────────────────────

/** Un aviso por cliente. Mismos cálculos que Ingresos → Cargos. */
export function avisosDeCobros(cargos: Cargo[], hoy: string): AvisoCobro[] {
    const pendientes = totalPendientePorServicio(cargos);
    const clientes = new Map<string, { nombre: string; color: string; servicios: Map<string, ServicioVencido> }>();

    for (const c of cargos) {
        if (calcularEstadoCargo(c.monto, c.montoCubierto, c.vencimiento, hoy) !== 'VENCIDO') continue;
        const cliente = clientes.get(c.clienteId) ?? {
            nombre: c.clienteNombre ?? '—',
            color: c.clienteColor ?? '',
            servicios: new Map<string, ServicioVencido>(),
        };
        clientes.set(c.clienteId, cliente);
        const servicio = cliente.servicios.get(c.servicioId) ?? {
            servicioId: c.servicioId,
            nombre: nombreServicio(c),
            moneda: c.moneda,
            vencido: 0,
            pendiente: pendientes.get(c.servicioId) ?? 0,
            cargos: [],
        };
        cliente.servicios.set(c.servicioId, servicio);
        const saldo = centavos(c.monto - c.montoCubierto);
        servicio.vencido = centavos(servicio.vencido + saldo);
        servicio.cargos.push({
            id: c.id,
            vencimiento: dateToSqlDateString(new Date(c.vencimiento)),
            monto: c.monto,
            saldo,
        });
    }

    return [...clientes].map(([clienteId, { nombre, color, servicios: porServicio }]) => {
        const servicios = [...porServicio.values()];
        for (const s of servicios) s.cargos.sort((a, b) => a.vencimiento.localeCompare(b.vencimiento));
        const totales = MONEDAS.map((moneda) => ({
            moneda,
            monto: centavos(servicios.filter((s) => s.moneda === moneda).reduce((t, s) => t + s.vencido, 0)),
        })).filter((t) => t.monto > 0);
        const cantidad = servicios.reduce((t, s) => t + s.cargos.length, 0);
        return {
            tipo: 'COBRO',
            clave: `cobro:${clienteId}`,
            nivel: 'URGENTE',
            titulo: nombre,
            detalle: `${cantidad} ${cantidad === 1 ? 'cargo vencido' : 'cargos vencidos'}: ${totales
                .map((t) => formatCurrency(t.monto, t.moneda))
                .join(' + ')}`,
            clienteId,
            clienteColor: color,
            totales,
            servicios,
        };
    });
}

// ─── Pagos manuales ─────────────────────────────────────────────────────────

/** Un aviso por cada vencimiento sin pagar, hasta "hasta" (inclusive). */
export function avisosDePagos(gastosFijos: GastoFijo[], hasta: string): AvisoPago[] {
    return gastosFijos.flatMap((g) =>
        pagosPendientes(g, hasta).map((pago) => ({
            tipo: 'PAGO' as const,
            clave: `pago:${g.id}:${pago.vencimiento}`,
            nivel: 'URGENTE' as const,
            titulo: g.nombre,
            detalle: `Vencimiento del ${formatDate(pago.vencimiento)}: ${formatCurrency(pago.monto, pago.moneda)}`,
            gastoFijoId: g.id,
            ...pago,
            cuotas: g.cuotas,
            origenFondos: g.origenFondos,
        }))
    );
}

// ─── Saldos para los débitos automáticos ────────────────────────────────────

interface MovimientoProyectado extends SaldoArq {
    fecha: string;
    debitoAutomatico: boolean;
}

/**
 * Proyecta una cuenta. Parte de lo que hay hoy, aplica los movimientos ya
 * cargados con fecha futura y resta cada débito en su fecha, acumulados. No
 * cuenta cobros que no entraron ni pagos manuales sin hacer.
 *
 * "pesosLibres" dice cuántos pesos quedan con cada saldo: si da negativo, no
 * alcanza. En una cuenta en pesos es el saldo; en ARQ, ver pesosLibresArq.
 */
export function proyectarSaldo<D extends SaldoArq & { fecha: string }>(
    movimientos: MovimientoProyectado[],
    debitos: D[], // ars y usdc: cuánto sale de cada moneda
    hoy: string,
    pesosLibres: (saldo: SaldoArq) => number = ({ ars }) => ars
) {
    const sumar = (a: SaldoArq, b: SaldoArq, signo: 1 | -1 = 1): SaldoArq => ({
        ars: redondear(a.ars + signo * b.ars),
        usdc: redondear(a.usdc + signo * b.usdc),
    });
    const ordenados = [...movimientos].sort((a, b) => a.fecha.localeCompare(b.fecha));

    let saldo: SaldoArq = { ars: 0, usdc: 0 };
    let negativo = false;
    // Los movimientos de un mismo día (en ARQ, pesos y USDC) se evalúan juntos.
    for (const fecha of new Set(ordenados.filter((m) => m.fecha <= hoy).map((m) => m.fecha))) {
        const delDia = ordenados.filter((m) => m.fecha === fecha);
        saldo = delDia.reduce((total, m) => sumar(total, m), saldo);
        // Sigue en negativo desde que la dejó así un débito automático.
        negativo = pesosLibres(saldo) < 0 && (negativo || delDia.some((m) => m.debitoAutomatico));
    }
    const saldoHoy = saldo;

    const futuros = ordenados.filter((m) => m.fecha > hoy);
    let siguiente = 0;
    const proyectados = debitos
        // Uno atrasado (el cron no corrió) se va a debitar en la próxima corrida.
        .map((d) => ({ ...d, fecha: d.fecha < hoy ? hoy : d.fecha }))
        .sort((a, b) => a.fecha.localeCompare(b.fecha))
        .map((debito) => {
            while (siguiente < futuros.length && futuros[siguiente].fecha <= debito.fecha) {
                saldo = sumar(saldo, futuros[siguiente++]);
            }
            saldo = sumar(saldo, debito, -1);
            return { debito, saldo, libres: pesosLibres(saldo) };
        });

    // En pesos: lo máximo que llega a faltar dentro de esos días.
    const faltante = (cantidadDias: number) => {
        const hasta = sumarDias(hoy, cantidadDias);
        const minimo = Math.min(
            0,
            negativo ? pesosLibres(saldoHoy) : 0,
            ...proyectados.filter((p) => p.debito.fecha <= hasta).map((p) => p.libres)
        );
        return minimo < 0 ? redondear(-minimo) : 0; // sin -0
    };
    return {
        saldoHoy,
        negativo,
        faltante7: faltante(DIAS_AVISO_SALDO),
        faltante30: faltante(DIAS_DETALLE_SALDO),
        proyectados,
        primerDescubierto: proyectados.find((p) => p.libres < 0)?.debito.fecha ?? null,
    };
}

/** La cotización cripto, si todavía sirve para afirmar que ARQ alcanza. */
function cotizacionVigente(cripto: CotizacionCripto | null, hoy: string): CotizacionCripto | null {
    if (!cripto || !(cripto.venta > 0)) return null;
    return cripto.actualizadaAt.slice(0, 10) >= sumarDias(hoy, -DIAS_COTIZACION_VALIDA) ? cripto : null;
}

/**
 * Un aviso por cada cuenta que no alcanza para todos sus débitos automáticos
 * juntos: desde 7 días antes, urgente desde 2 días antes o si un débito ya la
 * dejó sin fondos. Mercado Pago y Caja de Ahorro se llevan en pesos. En ARQ se
 * cuenta junto lo que hay en USDC y lo que se puede convertir de los pesos al
 * dólar cripto venta (ver balance-mensual/arq.ts).
 */
export function avisosDeSaldos(
    {
        gastosFijos,
        movimientos,
        blueVenta,
        cripto,
    }: Pick<DatosAvisos, 'gastosFijos' | 'movimientos' | 'blueVenta' | 'cripto'>,
    hoy: string
): AvisoSaldo[] {
    const limite = sumarDias(hoy, DIAS_AVISO_SALDO);
    const hasta = sumarDias(hoy, DIAS_DETALLE_SALDO);
    const cotizacion = cotizacionVigente(cripto, hoy);

    return (['CUENTA', 'CAJA_AHORRO', 'ARQ'] as const).flatMap((cuenta): AvisoSaldo[] => {
        const esArq = cuenta === 'ARQ';
        const debitos = gastosFijos
            .filter((g) => g.origenFondos === cuenta)
            .flatMap((g) => debitosPendientes(g, hasta).map((d) => ({ ...d, nombre: g.nombre, fecha: d.vencimiento })));

        const base = {
            tipo: 'SALDO' as const,
            clave: `saldo:${cuenta}`,
            titulo: ORIGEN_FONDOS_LABELS[cuenta],
            cuenta,
            moneda: (esArq ? 'USD' : 'ARS') as Moneda,
        };
        const sinComprobar: AvisoSaldo = {
            ...base,
            nivel: 'ATENCION',
            detalle: 'No se puede comprobar si alcanza para los próximos débitos automáticos',
            situacion: null,
        };

        // Sin datos no se puede decir que alcanza, pero sólo importa si hay algo por debitar.
        const dias = movimientos[cuenta];
        const faltaBlue = !esArq && !(blueVenta !== null && blueVenta > 0) && debitos.some((d) => d.moneda === 'USD');
        if (dias === null || dias.some((d) => d.total === null) || faltaBlue) {
            return debitos.some((d) => d.fecha <= limite) ? [sinComprobar] : [];
        }

        const proyeccion = proyectarSaldo(
            dias.map((d) => ({
                fecha: d.fecha,
                debitoAutomatico: d.debitoAutomatico,
                ars: d.moneda === 'ARS' ? d.total! : 0,
                usdc: d.moneda === 'USDC' ? d.total! : 0,
            })),
            debitos.map((d) =>
                d.moneda === 'ARS'
                    ? { ...d, ars: d.monto, usdc: 0 }
                    : esArq
                      ? { ...d, ars: 0, usdc: d.monto }
                      : { ...d, ars: centavos(d.monto * blueVenta!), usdc: 0 }
            ),
            hoy,
            // Sin cotización, cualquier conversión que haga falta cuenta como no cubierta.
            esArq ? (saldo) => pesosLibresArq(saldo, cotizacion?.venta ?? null) ?? -Infinity : undefined
        );
        const { saldoHoy, negativo, primerDescubierto, proyectados } = proyeccion;
        if (!negativo && (!primerDescubierto || primerDescubierto > limite)) return [];
        if (esArq && !cotizacion) return [sinComprobar];

        // En ARQ todo se muestra en dólares; lo que falta, redondeado para arriba.
        const venta = esArq ? cotizacion!.venta : null;
        const enMoneda = (pesos: number) => (venta ? Math.ceil(redondear((pesos / venta) * 100)) / 100 : pesos);
        const mostrar = (saldo: SaldoArq) =>
            venta ? redondearCapacidad(capacidadArqUsd(saldo, venta)!) : saldo.ars;
        const situacion = {
            saldo: mostrar(saldoHoy),
            negativo,
            faltante7: enMoneda(proyeccion.faltante7),
            faltante30: enMoneda(proyeccion.faltante30),
            debitos: proyectados.map(({ debito, saldo, libres }) => ({
                nombre: debito.nombre,
                fecha: debito.fecha,
                monto: !venta ? debito.ars : debito.moneda === 'USD' ? debito.monto : enMoneda(debito.ars),
                saldo: mostrar(saldo),
                cubierto: libres >= 0,
            })),
            arq: cotizacion && esArq ? { ...saldoHoy, cotizacion } : null,
        };

        const urgente =
            negativo || (primerDescubierto !== null && primerDescubierto <= sumarDias(hoy, DIAS_URGENTE_SALDO));
        // En ARQ lo que falta cambia con cada cotización: el detalle lleva lo
        // comprometido, para no guardar un cambio en el historial cada vez.
        const comprometido = MONEDAS.map((moneda) => ({
            moneda,
            monto: centavos(
                debitos.filter((d) => d.moneda === moneda && d.fecha <= limite).reduce((t, d) => t + d.monto, 0)
            ),
        }))
            .filter((t) => t.monto > 0)
            .map((t) => formatCurrency(t.monto, t.moneda))
            .join(' + ');
        const detalle = esArq
            ? negativo
                ? 'Los débitos automáticos ya superaron lo disponible en pesos y USDC'
                : `Los pesos y USDC disponibles no alcanzan para los débitos automáticos de los próximos ${DIAS_AVISO_SALDO} días (${comprometido})`
            : negativo
              ? `Saldo negativo después de un débito automático. Faltan ${formatCurrency(situacion.faltante7, 'ARS')}`
              : `Faltan ${formatCurrency(situacion.faltante7, 'ARS')} para los débitos automáticos de los próximos ${DIAS_AVISO_SALDO} días`;
        return [{ ...base, nivel: urgente ? 'URGENTE' : 'ATENCION', detalle, situacion }];
    });
}

// ─── Todo junto ─────────────────────────────────────────────────────────────

/** Fecha que ordena un aviso: primero lo más viejo. */
function fechaDeAviso(aviso: Aviso): string {
    if (aviso.tipo === 'PAGO') return aviso.vencimiento;
    if (aviso.tipo === 'SALDO') return aviso.situacion?.debitos[0]?.fecha ?? '';
    return aviso.servicios.flatMap((s) => s.cargos.map((c) => c.vencimiento)).sort()[0];
}

export function calcularAvisos(datos: DatosAvisos, hoy: string, ahora = Date.now()): Avisos {
    const pagos = avisosDePagos(datos.gastosFijos, sumarDias(hoy, DIAS_PROXIMOS_PAGOS));
    const pendientes: Aviso[] = [
        ...avisosDeCobros(datos.cargos, hoy),
        // Lo que vence hoy todavía no está vencido, igual que los cargos.
        ...pagos.filter((p) => p.vencimiento < hoy),
        ...avisosDeSaldos(datos, hoy),
    ];
    return {
        pendientes: pendientes.sort(
            (a, b) =>
                Number(b.nivel === 'URGENTE') - Number(a.nivel === 'URGENTE') ||
                fechaDeAviso(a).localeCompare(fechaDeAviso(b)) ||
                a.clave.localeCompare(b.clave)
        ),
        proximos: pagos
            .filter((p) => p.vencimiento >= hoy)
            .sort((a, b) => a.vencimiento.localeCompare(b.vencimiento) || a.clave.localeCompare(b.clave)),
        calculadoAt: ahora,
    };
}
