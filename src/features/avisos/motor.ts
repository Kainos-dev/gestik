// Motor de Avisos (lógica pura, sin base de datos). Los avisos se calculan
// siempre a partir de las obligaciones reales: no hay nada guardado que se
// pueda desactualizar. Lo usan el contador, la pantalla, la sincronización del
// historial y, más adelante, una mensajería.
import type { DiaDeCuenta } from '@/features/balance-mensual/queries';
import { calcularEstadoCargo, nombreServicio, totalPendientePorServicio } from '@/features/cargos/services';
import type { Cargo } from '@/features/cargos/types';
import type { GastoFijo, OrigenFondos } from '@/features/gastos/types';
import { debitosPendientes, pagosPendientes, sumarDias } from '@/features/gastos/vencimientos';
import { ORIGEN_FONDOS_LABELS } from '@/lib/constants';
import { MONEDAS, formatCurrency } from '@/lib/moneda';
import { dateToSqlDateString, formatDate } from '@/lib/utils';
import type { Aviso, AvisoCobro, AvisoPago, AvisoSaldo, Avisos, MonedaSaldo, ServicioVencido } from './types';

export const DIAS_AVISO_SALDO = 7;
export const DIAS_URGENTE_SALDO = 2;
export const DIAS_DETALLE_SALDO = 30;
export const DIAS_PROXIMOS_PAGOS = 7;

export type MovimientosPorCuenta = Record<OrigenFondos, DiaDeCuenta[] | null>;

export interface DatosAvisos {
    cargos: Cargo[];
    gastosFijos: GastoFijo[];
    movimientos: MovimientosPorCuenta;
    blueVenta: number | null; // sólo para un débito en dólares desde una cuenta en pesos
}

// Los USDC llevan hasta 6 decimales: se redondea para no arrastrar errores.
const redondear = (n: number) => Math.round(n * 1e6) / 1e6;
const centavos = (n: number) => Math.round(n * 100) / 100;

export function formatSaldo(monto: number, moneda: MonedaSaldo): string {
    return moneda === 'ARS'
        ? formatCurrency(monto, 'ARS')
        : `${monto.toLocaleString('es-AR', { maximumFractionDigits: 6 })} USDC`;
}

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

/**
 * Proyecta el saldo de una cuenta y moneda. Parte de lo que hay hoy, aplica los
 * movimientos ya cargados con fecha futura y resta cada débito en su fecha. No
 * cuenta cobros que no entraron ni pagos manuales sin hacer.
 */
export function proyectarSaldo(
    dias: { fecha: string; total: number; debitoAutomatico: boolean }[],
    debitos: { nombre: string; fecha: string; monto: number }[],
    hoy: string
) {
    let saldo = 0;
    let negativo = false;
    for (const dia of dias.filter((d) => d.fecha <= hoy)) {
        saldo = redondear(saldo + dia.total);
        // Sigue en negativo desde que la dejó así un débito automático.
        negativo = saldo < 0 && (negativo || dia.debitoAutomatico);
    }
    const saldoHoy = saldo;

    const futuros = dias.filter((d) => d.fecha > hoy).sort((a, b) => a.fecha.localeCompare(b.fecha));
    const proyectados: AvisoSaldo['situacion'] extends infer S
        ? S extends { debitos: infer D } ? D : never
        : never = [];
    let siguiente = 0;
    // Uno atrasado (el cron no corrió) se va a debitar en la próxima corrida.
    const ordenados = debitos
        .map((d) => ({ ...d, fecha: d.fecha < hoy ? hoy : d.fecha }))
        .sort((a, b) => a.fecha.localeCompare(b.fecha));
    for (const debito of ordenados) {
        while (siguiente < futuros.length && futuros[siguiente].fecha <= debito.fecha) {
            saldo = redondear(saldo + futuros[siguiente++].total);
        }
        saldo = redondear(saldo - debito.monto);
        proyectados.push({ ...debito, saldo });
    }

    const faltante = (cantidadDias: number) => {
        const hasta = sumarDias(hoy, cantidadDias);
        const saldos = proyectados.filter((d) => d.fecha <= hasta).map((d) => d.saldo);
        const minimo = Math.min(0, negativo ? saldoHoy : 0, ...saldos);
        return minimo < 0 ? redondear(-minimo) : 0; // sin -0
    };
    return {
        saldo: saldoHoy,
        negativo,
        faltante7: faltante(DIAS_AVISO_SALDO),
        faltante30: faltante(DIAS_DETALLE_SALDO),
        debitos: proyectados,
        primerDescubierto: proyectados.find((d) => d.saldo < 0)?.fecha ?? null,
    };
}

/**
 * Un aviso por cada cuenta y moneda que no alcanza para sus débitos automáticos:
 * desde 7 días antes, urgente desde 2 días antes o si un débito ya la dejó en
 * negativo. Nunca convierte entre los pesos y los USDC de ARQ.
 */
export function avisosDeSaldos(
    { gastosFijos, movimientos, blueVenta }: Pick<DatosAvisos, 'gastosFijos' | 'movimientos' | 'blueVenta'>,
    hoy: string
): AvisoSaldo[] {
    const cuentas: { cuenta: OrigenFondos; moneda: MonedaSaldo }[] = [
        { cuenta: 'CUENTA', moneda: 'ARS' },
        { cuenta: 'CAJA_AHORRO', moneda: 'ARS' },
        { cuenta: 'ARQ', moneda: 'ARS' },
        { cuenta: 'ARQ', moneda: 'USDC' },
    ];
    const limite = sumarDias(hoy, DIAS_AVISO_SALDO);
    const hasta = sumarDias(hoy, DIAS_DETALLE_SALDO);

    return cuentas.flatMap(({ cuenta, moneda }): AvisoSaldo[] => {
        const debitos = gastosFijos
            .filter((g) => g.origenFondos === cuenta)
            .flatMap((g) => debitosPendientes(g, hasta).map((d) => ({ ...d, nombre: g.nombre })))
            // En ARQ, un gasto en dólares sale de los USDC y uno en pesos, de los pesos.
            .filter((d) => cuenta !== 'ARQ' || (d.moneda === 'USD') === (moneda === 'USDC'))
            .map((d) => ({
                nombre: d.nombre,
                fecha: d.vencimiento,
                monto:
                    cuenta === 'ARQ' || d.moneda === 'ARS'
                        ? d.monto
                        : blueVenta !== null && blueVenta > 0
                          ? centavos(d.monto * blueVenta)
                          : null,
            }));
        const dias = movimientos[cuenta]?.filter((d) => d.moneda === moneda) ?? null;

        const base = {
            tipo: 'SALDO' as const,
            clave: `saldo:${cuenta}:${moneda}`,
            titulo: `${ORIGEN_FONDOS_LABELS[cuenta]} · ${moneda === 'ARS' ? 'Pesos' : 'USDC'}`,
            cuenta,
            moneda,
        };

        const sinDatos =
            dias === null || dias.some((d) => d.total === null) || debitos.some((d) => d.monto === null);
        if (sinDatos) {
            // Sin datos no se puede decir que alcanza, pero sólo importa si hay algo por debitar.
            if (!debitos.some((d) => d.fecha <= limite)) return [];
            return [
                {
                    ...base,
                    nivel: 'ATENCION',
                    detalle: 'No se puede comprobar si alcanza para los próximos débitos automáticos.',
                    situacion: null,
                },
            ];
        }

        const { primerDescubierto, ...situacion } = proyectarSaldo(
            dias.map((d) => ({ ...d, total: d.total! })),
            debitos.map((d) => ({ ...d, monto: d.monto! })),
            hoy
        );
        if (!situacion.negativo && (!primerDescubierto || primerDescubierto > limite)) return [];
        const urgente =
            situacion.negativo ||
            (primerDescubierto !== null && primerDescubierto <= sumarDias(hoy, DIAS_URGENTE_SALDO));
        return [
            {
                ...base,
                nivel: urgente ? 'URGENTE' : 'ATENCION',
                detalle: situacion.negativo
                    ? `Saldo negativo después de un débito automático. Faltan ${formatSaldo(situacion.faltante7, moneda)}`
                    : `Faltan ${formatSaldo(situacion.faltante7, moneda)} para los débitos automáticos de los próximos ${DIAS_AVISO_SALDO} días`,
                situacion,
            },
        ];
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
