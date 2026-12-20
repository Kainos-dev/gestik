// Motor de Avisos (lógica pura, sin base de datos). Los avisos se calculan
// siempre a partir de las obligaciones reales: no hay nada guardado que se
// pueda desactualizar. Lo usan el contador, la pantalla, la sincronización del
// historial y, más adelante, una mensajería.
import {
    capacidadArqUsd,
    cotizacionSirvePara,
    pesosLibresArq,
    redondearCapacidad,
    type SaldoArq,
} from '@/features/balance-mensual/arq';
import type { DiaDeCuenta } from '@/features/balance-mensual/queries';
import { nombreServicio, restanteDeCargo, totalPendientePorServicio } from '@/features/cargos/services';
import type { Cargo } from '@/features/cargos/types';
import type { GastoFijo, OrigenFondos } from '@/features/gastos/types';
import {
    debitosPendientes,
    pagosPendientes,
    pagosPosteriores,
    sePuedePagar,
    sumarDias,
    type PagoProgramado,
} from '@/features/gastos/vencimientos';
import { cobrosSinCargo, periodoQueTermina } from '@/features/services/calendario';
import type { Servicio } from '@/features/services/types';
import { ORIGEN_FONDOS_LABELS } from '@/lib/constants';
import type { CotizacionCripto } from '@/lib/cotizacion-cripto';
import { MONEDAS, formatCurrency, type Moneda } from '@/lib/moneda';
import { dateToSqlDateString, formatDate } from '@/lib/utils';
import type {
    Aviso,
    AvisoCobro,
    AvisoPago,
    AvisoSaldo,
    AvisoCobroExtraordinario,
    Avisos,
    CobroDeAviso,
    ObligacionProxima,
} from './types';
import type { IngresoExtraordinario } from '@/features/ingresos-extraordinarios/types';

// Lo que vence hasta tantos días después de hoy (inclusive; hoy es el día 0) va
// a Pendientes, junto con lo vencido. Lo posterior, a Próximos. También es
// hasta dónde tiene que alcanzar el saldo para los débitos automáticos.
export const DIAS_ANTICIPACION = 5;
export const DIAS_URGENTE_SALDO = 2;
export const DIAS_DETALLE_SALDO = 30;

export type MovimientosPorCuenta = Record<OrigenFondos, DiaDeCuenta[] | null>;

export interface DatosAvisos {
    cargos: Cargo[];
    servicios: Servicio[];
    gastosFijos: GastoFijo[];
    movimientos: MovimientosPorCuenta;
    ingresosExtraordinarios?: IngresoExtraordinario[];
    blueVenta: number | null; // sólo para un débito en dólares desde Mercado Pago
    cripto: CotizacionCripto | null; // sólo para ARQ
}

// Los USDC llevan hasta 6 decimales: se redondea para no arrastrar errores.
const redondear = (n: number) => Math.round(n * 1e6) / 1e6;
const centavos = (n: number) => Math.round(n * 100) / 100;

// ─── Cobros ─────────────────────────────────────────────────────────────────

const PREFIJO_PROXIMO = 'proximo:';

export const esSeguimientoDeProximo = (clave: string) => clave.startsWith(PREFIJO_PROXIMO);

export interface Cobro extends CobroDeAviso {
    clienteId: string;
    clienteNombre: string;
    clienteColor: string;
    servicioId: string;
    servicioNombre: string;
    moneda: Moneda;
}

/**
 * Todos los cobros, incluso los ya cubiertos: los cargos creados (mismos
 * cálculos que Ingresos → Cargos) y los programados que todavía no tienen
 * cargo, porque el cron recién lo crea el día que vence. De los programados van
 * los que caen hasta "limite" y, si el servicio no debe otro cargo posterior,
 * el siguiente. Lo cobrado de más los cubre en orden, igual que cuando se
 * crean. No guarda nada.
 */
function todosLosCobros(cargos: Cargo[], servicios: Servicio[], limite: string): Cobro[] {
    const clave = (servicioId: string, vencimiento: string) => `${PREFIJO_PROXIMO}cobro:${servicioId}:${vencimiento}`;

    const creados = cargos.map((c): Cobro => {
        const vencimiento = dateToSqlDateString(new Date(c.vencimiento));
        return {
            clave: clave(c.servicioId, vencimiento),
            clienteId: c.clienteId,
            clienteNombre: c.clienteNombre ?? '—',
            clienteColor: c.clienteColor ?? '',
            servicioId: c.servicioId,
            servicioNombre: nombreServicio(c),
            moneda: c.moneda,
            vencimiento,
            monto: c.monto,
            saldo: restanteDeCargo(c),
            programado: false,
        };
    });

    const programados = servicios
        .filter((s) => s.estado === 'ACTIVO' && s.frecuencia !== 'UNICO')
        .flatMap((s) => {
            const { hasta, siguiente } = cobrosSinCargo(s, limite);
            const debeOtro = creados.some((c) => c.servicioId === s.id && c.vencimiento > limite && c.saldo > 0);
            let aFavor = s.saldoAFavor;
            return [...hasta, ...(siguiente && !debeOtro ? [siguiente] : [])].map((vencimiento): Cobro => {
                const cubierto = Math.min(aFavor, s.precio);
                aFavor = centavos(aFavor - cubierto);
                return {
                    clave: clave(s.id, vencimiento),
                    clienteId: s.clienteId,
                    clienteNombre: s.clienteNombre ?? '—',
                    clienteColor: s.clienteColor ?? '',
                    servicioId: s.id,
                    servicioNombre: nombreServicio({
                        servicioTipo: s.tipo,
                        servicioNombrePersonalizado: s.nombrePersonalizado,
                    }),
                    moneda: s.moneda,
                    vencimiento,
                    monto: s.precio,
                    saldo: centavos(s.precio - cubierto),
                    programado: true,
                };
            });
        });
    return [...creados, ...programados];
}

/** Un cobro que todavía no tiene cargo, para consultarlo y cobrarlo desde Ingresos. */
export interface CobroProgramado extends Cobro {
    inicioPeriodo: string; // "YYYY-MM-DD"
}

// Cuánto hacia adelante se recorre para encontrar el primer cobro que no esté
// ya cubierto por lo cobrado de más.
const DIAS_PARA_ADELANTOS = 800;

/**
 * Los cobros que todavía no tienen cargo, para Ingresos: de cada servicio, los
 * que ya corresponden (el cron todavía no pasó), los cubiertos por adelantado y
 * el siguiente que falta cobrar. El mismo cálculo que Avisos, con lo cobrado de
 * más ya aplicado. No guarda nada ni crea cargos.
 */
export function cobrosProgramados(cargos: Cargo[], servicios: Servicio[], hoy: string): CobroProgramado[] {
    const porId = new Map(servicios.map((s) => [s.id, s]));
    const conSiguiente = new Set<string>();
    return todosLosCobros(cargos, servicios, sumarDias(hoy, DIAS_PARA_ADELANTOS))
        .filter((c) => c.programado)
        .sort((a, b) => a.vencimiento.localeCompare(b.vencimiento))
        .filter((c) => {
            if (c.saldo === 0 || c.vencimiento <= hoy) return true;
            if (conSiguiente.has(c.servicioId)) return false;
            conSiguiente.add(c.servicioId);
            return true;
        })
        .map((c) => {
            const servicio = porId.get(c.servicioId)!;
            const inicioPeriodo = servicio.cobraAlFinalizar
                ? dateToSqlDateString(periodoQueTermina(new Date(`${c.vencimiento}T00:00:00Z`), servicio))
                : c.vencimiento;
            return { ...c, inicioPeriodo };
        });
}

/** "2 cargos vencidos: $ 100 · 1 cobro por vencer: US$ 20". Lo de hoy todavía no está vencido. */
function detalleDeCobros(cobros: Cobro[], hoy: string): string {
    const parte = (lista: Cobro[], uno: string, varios: string) =>
        lista.length === 0
            ? null
            : `${lista.length} ${lista.length === 1 ? uno : varios}: ${totalesDe(lista)
                  .map((t) => formatCurrency(t.monto, t.moneda))
                  .join(' + ')}`;
    return [
        parte(cobros.filter((c) => c.vencimiento < hoy), 'cargo vencido', 'cargos vencidos'),
        parte(cobros.filter((c) => c.vencimiento >= hoy), 'cobro por vencer', 'cobros por vencer'),
    ]
        .filter((texto) => texto !== null)
        .join(' · ');
}

function totalesDe(cobros: Cobro[]) {
    return MONEDAS.map((moneda) => ({
        moneda,
        monto: centavos(cobros.filter((c) => c.moneda === moneda).reduce((t, c) => t + c.saldo, 0)),
    })).filter((t) => t.monto > 0);
}

/** Un aviso por cliente con los cobros de la lista. */
function agruparPorCliente(
    cobros: Cobro[],
    clave: string,
    hoy: string,
    sugerido: (servicioId: string, delServicio: Cobro[]) => number | null
): AvisoCobro[] {
    const ordenados = [...cobros].sort((a, b) => a.vencimiento.localeCompare(b.vencimiento));
    return [...new Set(ordenados.map((c) => c.clienteId))].map((clienteId) => {
        const delCliente = ordenados.filter((c) => c.clienteId === clienteId);
        const { clienteNombre, clienteColor } = delCliente[0];
        return {
            tipo: 'COBRO',
            clave: `${clave}:${clienteId}`,
            nivel: delCliente[0].vencimiento <= hoy ? 'URGENTE' : 'ATENCION',
            titulo: clienteNombre,
            detalle: detalleDeCobros(delCliente, hoy),
            clienteId,
            clienteColor,
            totales: totalesDe(delCliente),
            servicios: [...new Set(delCliente.map((c) => c.servicioId))].map((servicioId) => {
                const delServicio = delCliente.filter((c) => c.servicioId === servicioId);
                return {
                    servicioId,
                    nombre: delServicio[0].servicioNombre,
                    moneda: delServicio[0].moneda,
                    total: centavos(delServicio.reduce((t, c) => t + c.saldo, 0)),
                    sugerido: sugerido(servicioId, delServicio),
                    cobros: delServicio.map(({ clave, vencimiento, monto, saldo, programado }) => ({
                        clave,
                        vencimiento,
                        monto,
                        saldo,
                        programado,
                    })),
                };
            }),
        };
    });
}

/**
 * Cobros sin completar, agrupados por cliente: hasta "limite" (inclusive) en
 * Pendientes y los posteriores en Próximos. Un cobro está en uno solo.
 */
export function avisosDeCobros(cargos: Cargo[], servicios: Servicio[], hoy: string) {
    const limite = sumarDias(hoy, DIAS_ANTICIPACION);
    const cobros = todosLosCobros(cargos, servicios, limite);
    const sinCobrar = cobros.filter((c) => c.saldo > 0);
    const cercanos = sinCobrar.filter((c) => c.vencimiento <= limite);
    const posteriores = sinCobrar.filter((c) => c.vencimiento > limite);

    // El mismo monto que sugiere Ingresos → Cargos (todo lo que deben los cargos
    // del servicio), más los cobros programados del aviso.
    const deCargos = totalPendientePorServicio(cargos);
    const sumarProgramados = (servicioId: string, delServicio: Cobro[]) =>
        centavos(
            (deCargos.get(servicioId) ?? 0) +
                delServicio.filter((c) => c.programado).reduce((t, c) => t + c.saldo, 0)
        );
    const conCercanos = new Set(cercanos.map((c) => c.servicioId));
    return {
        pendientes: agruparPorCliente(cercanos, 'cobro', hoy, sumarProgramados),
        proximos: agruparPorCliente(posteriores, 'cobro-proximo', hoy, (servicioId, delServicio) =>
            conCercanos.has(servicioId) ? null : sumarProgramados(servicioId, delServicio)
        ),
        seguimiento: {
            proximas: posteriores.map(
                (c): ObligacionProxima => ({
                    clave: c.clave,
                    tipo: 'COBRO',
                    titulo: c.clienteNombre,
                    detalle: `${c.servicioNombre}, cobro del ${formatDate(c.vencimiento)}: ${formatCurrency(c.saldo, c.moneda)}`,
                })
            ),
            // Una clave con algo sin cobrar no está resuelta.
            resueltas: cobros.filter((c) => c.saldo === 0 && !sinCobrar.some((s) => s.clave === c.clave)).map((c) => c.clave),
        },
    };
}

// ─── Cobros de ingresos extraordinarios ─────────────────────────────────────

/**
 * Un aviso por ingreso extraordinario con cuotas (o pago único) sin cobrar: hasta
 * "limite" (inclusive) en Pendientes y, si no tiene nada ahí, la siguiente cuota
 * en Próximos. Las cuotas vencidas siguen en Pendientes mientras tengan saldo. Un
 * ingreso sin vencimiento no tiene fecha: nunca está atrasado ni genera aviso.
 */
export function avisosDeIngresosExtraordinarios(ingresos: IngresoExtraordinario[], hoy: string) {
    const limite = sumarDias(hoy, DIAS_ANTICIPACION);
    const clave = (i: IngresoExtraordinario, fecha: string) => `${PREFIJO_PROXIMO}extra:${i.id}:${fecha}`;
    const pendientes: AvisoCobroExtraordinario[] = [];
    const proximos: AvisoCobroExtraordinario[] = [];
    const resueltas: string[] = [];

    for (const ingreso of ingresos) {
        if (ingreso.estado === 'ANULADO' || ingreso.modalidad === 'SIN_VENCIMIENTO') continue;
        const cuotaDeAviso = (c: IngresoExtraordinario['cuotas'][number]) => ({
            numero: c.numero,
            total: ingreso.modalidad === 'CUOTAS' ? ingreso.cuotas.length : null,
            vencimiento: c.fecha,
            monto: c.monto,
            saldo: c.restante,
        });
        const sinCobrar = ingreso.cuotas.filter((c) => c.restante > 0);
        resueltas.push(...ingreso.cuotas.filter((c) => c.restante === 0).map((c) => clave(ingreso, c.fecha)));
        const cercanas = sinCobrar.filter((c) => c.fecha <= limite);
        const posteriores = sinCobrar.filter((c) => c.fecha > limite);
        const armar = (cuotas: typeof sinCobrar, claveAviso: string): AvisoCobroExtraordinario => {
            const total = centavos(cuotas.reduce((t, c) => t + c.restante, 0));
            const vencidas = cuotas.filter((c) => c.fecha < hoy);
            const porVencer = cuotas.filter((c) => c.fecha >= hoy);
            const parte = (lista: typeof cuotas, uno: string, varios: string) =>
                lista.length === 0
                    ? null
                    : `${lista.length} ${lista.length === 1 ? uno : varios}: ${formatCurrency(centavos(lista.reduce((t, c) => t + c.restante, 0)), ingreso.moneda)}`;
            return {
                tipo: 'EXTRAORDINARIO',
                clave: claveAviso,
                nivel: cuotas[0].fecha <= hoy ? 'URGENTE' : 'ATENCION',
                titulo: `${ingreso.persona} · ${ingreso.concepto}`,
                detalle: [parte(vencidas, 'cuota vencida', 'cuotas vencidas'), parte(porVencer, 'cobro por vencer', 'cobros por vencer')]
                    .filter((t) => t !== null)
                    .join(' · '),
                ingreso,
                moneda: ingreso.moneda,
                total,
                cuotas: cuotas.map(cuotaDeAviso),
            };
        };
        if (cercanas.length) {
            pendientes.push(armar(cercanas, `cobro-extra:${ingreso.id}`));
        } else if (posteriores.length) {
            proximos.push(armar([posteriores[0]], `cobro-extra-proximo:${ingreso.id}`));
        }
    }
    return {
        pendientes,
        proximos,
        seguimiento: {
            proximas: proximos.map(
                (a): ObligacionProxima => ({
                    clave: clave(a.ingreso, a.cuotas[0].vencimiento),
                    tipo: 'COBRO',
                    titulo: a.titulo,
                    detalle: `Cobro del ${formatDate(a.cuotas[0].vencimiento)}: ${formatCurrency(a.cuotas[0].saldo, a.moneda)}`,
                })
            ),
            resueltas,
        },
    };
}

// ─── Pagos manuales ─────────────────────────────────────────────────────────

/**
 * Un aviso por cada vencimiento manual sin pagar: hasta "limite" (inclusive) en
 * Pendientes y los posteriores en Próximos. Los débitos automáticos nunca
 * aparecen acá.
 */
export function avisosDePagos(gastosFijos: GastoFijo[], hoy: string) {
    const limite = sumarDias(hoy, DIAS_ANTICIPACION);
    const clave = (g: GastoFijo, vencimiento: string) => `pago:${g.id}:${vencimiento}`;
    const aviso = (g: GastoFijo, pago: PagoProgramado): AvisoPago => ({
        tipo: 'PAGO',
        clave: clave(g, pago.vencimiento),
        nivel: pago.vencimiento <= hoy ? 'URGENTE' : 'ATENCION',
        titulo: g.nombre,
        detalle: `Vencimiento del ${formatDate(pago.vencimiento)}: ${formatCurrency(pago.monto, pago.moneda)}`,
        gastoFijoId: g.id,
        ...pago,
        cuotas: g.cuotas,
        origenFondos: g.origenFondos,
        sePuedePagar: sePuedePagar(g, pago.vencimiento, hoy),
    });
    const proximos = gastosFijos.flatMap((g) => pagosPosteriores(g, limite).map((pago) => aviso(g, pago)));
    return {
        pendientes: gastosFijos.flatMap((g) => pagosPendientes(g, limite).map((pago) => aviso(g, pago))),
        proximos,
        seguimiento: {
            proximas: proximos.map(
                (a): ObligacionProxima => ({
                    clave: PREFIJO_PROXIMO + a.clave,
                    tipo: 'PAGO',
                    titulo: a.titulo,
                    detalle: a.detalle,
                })
            ),
            resueltas: gastosFijos.flatMap((g) =>
                g.vencimientos
                    .filter((v) => v.estado === 'PAGADO')
                    .map((v) => PREFIJO_PROXIMO + clave(g, v.vencimiento))
            ),
        },
    };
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
        faltante: faltante(DIAS_ANTICIPACION),
        faltante30: faltante(DIAS_DETALLE_SALDO),
        proyectados,
        primerDescubierto: proyectados.find((p) => p.libres < 0)?.debito.fecha ?? null,
    };
}

/**
 * Un aviso por cada cuenta que no alcanza para todos sus débitos automáticos
 * juntos: desde 5 días antes, urgente desde 2 días antes o si un débito ya la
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
    const limite = sumarDias(hoy, DIAS_ANTICIPACION);
    const hasta = sumarDias(hoy, DIAS_DETALLE_SALDO);
    const cotizacion = cotizacionSirvePara(cripto, hoy) ? cripto : null;

    return (['CUENTA', 'CAJA_AHORRO', 'AHORRO', 'ARQ'] as const).flatMap((cuenta): AvisoSaldo[] => {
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
            faltante: enMoneda(proyeccion.faltante),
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
                : `Los pesos y USDC disponibles no alcanzan para los débitos automáticos de los próximos ${DIAS_ANTICIPACION} días (${comprometido})`
            : negativo
              ? `Saldo negativo después de un débito automático. Faltan ${formatCurrency(situacion.faltante, 'ARS')}`
              : `Faltan ${formatCurrency(situacion.faltante, 'ARS')} para los débitos automáticos de los próximos ${DIAS_ANTICIPACION} días`;
        return [{ ...base, nivel: urgente ? 'URGENTE' : 'ATENCION', detalle, situacion }];
    });
}

// ─── Todo junto ─────────────────────────────────────────────────────────────

/** Fecha que ordena un aviso: primero lo más viejo. */
function fechaDeAviso(aviso: Aviso): string {
    if (aviso.tipo === 'PAGO') return aviso.vencimiento;
    if (aviso.tipo === 'SALDO') return aviso.situacion?.debitos[0]?.fecha ?? '';
    if (aviso.tipo === 'EXTRAORDINARIO') return aviso.cuotas[0].vencimiento;
    return aviso.servicios.flatMap((s) => s.cobros.map((c) => c.vencimiento)).sort()[0];
}

const porFecha = (a: Aviso, b: Aviso) =>
    fechaDeAviso(a).localeCompare(fechaDeAviso(b)) || a.clave.localeCompare(b.clave);

export function calcularAvisos(datos: DatosAvisos, hoy: string, ahora = Date.now()): Avisos {
    const cobros = avisosDeCobros(datos.cargos, datos.servicios, hoy);
    const extraordinarios = avisosDeIngresosExtraordinarios(datos.ingresosExtraordinarios ?? [], hoy);
    const pagos = avisosDePagos(datos.gastosFijos, hoy);
    const pendientes: Aviso[] = [...cobros.pendientes, ...extraordinarios.pendientes, ...pagos.pendientes, ...avisosDeSaldos(datos, hoy)];
    return {
        pendientes: pendientes.sort(
            (a, b) => Number(b.nivel === 'URGENTE') - Number(a.nivel === 'URGENTE') || porFecha(a, b)
        ),
        proximos: [...cobros.proximos, ...extraordinarios.proximos, ...pagos.proximos].sort(porFecha),
        seguimiento: {
            proximas: [...cobros.seguimiento.proximas, ...extraordinarios.seguimiento.proximas, ...pagos.seguimiento.proximas],
            resueltas: [...cobros.seguimiento.resueltas, ...extraordinarios.seguimiento.resueltas, ...pagos.seguimiento.resueltas],
        },
        calculadoAt: ahora,
    };
}
