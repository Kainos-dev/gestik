// src/features/gastos/actions.ts
'use server';

import { z } from 'zod';
import type { PoolClient } from 'pg';
import { pool } from '@/lib/db';
import { revalidatePath } from 'next/cache';
import {
    GastoFijoSchema,
    GastoFijoInput,
    GastoFijoDatos,
    GastoSchema,
    GastoInput,
    PagoManualSchema,
    PagoManualInput,
    esCuentaSoloPesos,
} from './schema';
import {
    CalendarioGastoFijo,
    periodoSinVigencia,
    primerPagoSinRepetir,
    proximoPago,
    proximoVencimientoAlEditar,
    siguientePago,
} from './calendario';
import { PLAN_NO_SE_DESACTIVA, fechasDeCuotas, importeCuota, montoDelPago, numeroDeCuota } from './cuotas';
import { getGastosFijos } from './queries';
import { GastoPosterior, OrigenFondos, ResultadoGastoFijo } from './types';
import { pagosPendientes, sumarDias } from './vencimientos';
import { refrescarAvisos } from '@/features/avisos/refrescar';
import {
    SIN_COTIZACION_ARQ,
    columnasDeConversion,
    conversionDeArq,
    esSinCotizacionArq,
} from '@/features/balance-mensual/conversion';
import { obtenerCotizacionCripto } from '@/lib/cotizacion-cripto';
import { estadoEfectivo, hoyEnArgentina, seReactiva } from '@/features/services/calendario';
import { guardarReactivacion, insertarPeriodo, leerPeriodos } from '@/features/vigencia/db';
import {
    desactivadoEn,
    errorAlDesactivar,
    errorAlReactivar,
    periodoEnCurso,
    type Vigencia,
} from '@/features/vigencia/periodos';
import type { Moneda } from '@/lib/moneda';
import { dateToSqlDateString, formatDate } from '@/lib/utils';

async function enTransaccion(fn: (client: PoolClient) => Promise<ResultadoGastoFijo>): Promise<ResultadoGastoFijo> {
    const client = await pool.connect();
    let resultado: ResultadoGastoFijo;
    try {
        await client.query('BEGIN');
        resultado = await fn(client);
        await client.query(resultado.ok ? 'COMMIT' : 'ROLLBACK');
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
    return resultado;
}

// Bloquea el gasto fijo y recién después lee lo que depende de él: así el cron,
// una edición y una desactivación simultáneas no se pisan ni generan dos veces
// el mismo pago.
async function bloquearGastoFijo(client: PoolClient, id: string) {
    const { rows: [fila] } = await client.query(
        `SELECT *, fecha_fin::text AS fecha_fin FROM gastos_fijos WHERE id = $1 FOR UPDATE`,
        [id]
    );
    if (!fila) return null;

    const calendario: CalendarioGastoFijo = {
        fechaInicio: fila.fecha_inicio,
        frecuencia: fila.frecuencia,
        proximoVencimiento: fila.proximo_vencimiento,
        fechaFin: fila.fecha_fin,
        periodos: await leerPeriodos(client, 'gasto_fijo_id', id),
    };
    return { fila, calendario };
}

function vigenciaDe({ fila, calendario }: NonNullable<Awaited<ReturnType<typeof bloquearGastoFijo>>>, hoy: string): Vigencia {
    const { fechaFin, periodos } = calendario;
    return {
        estado: fila.estado,
        estadoEfectivo: estadoEfectivo(fila.estado, fechaFin, hoy, periodos),
        fechaFin,
        periodos,
    };
}

// Gastos ya registrados de un gasto fijo desde un día (inclusive), y
// vencimientos manuales sin pagar. Un pago manual cuenta en la fecha de su
// vencimiento, aunque se haya pagado otro día.
async function gastosDesde(client: PoolClient, id: string, dia: string): Promise<GastoPosterior[]> {
    const { rows } = await client.query(
        `SELECT id, to_char(dia, 'YYYY-MM-DD') AS fecha, monto, moneda, pendiente
         FROM (
           SELECT g.id, COALESCE(v.vencimiento, (g.fecha AT TIME ZONE 'UTC')::date) AS dia,
                  g.monto, g.moneda, false AS pendiente
           FROM gastos g LEFT JOIN vencimientos_gasto_fijo v ON v.id = g.vencimiento_id
           WHERE g.gasto_fijo_id = $1
           UNION ALL
           SELECT v.id, v.vencimiento, v.monto, v.moneda, true
           FROM vencimientos_gasto_fijo v
           WHERE v.gasto_fijo_id = $1 AND v.descartado_at IS NULL
             AND NOT EXISTS (SELECT 1 FROM gastos g WHERE g.vencimiento_id = v.id)
         ) registros
         WHERE dia >= $2::date
         ORDER BY dia`,
        [id, dia]
    );
    return rows.map(({ pendiente, ...r }) => ({
        ...r,
        monto: Number(r.monto),
        ...(pendiente ? { pendiente: true as const } : {}),
    }));
}

// Fecha ("YYYY-MM-DD") del último pago generado, se haya pagado o no. Los
// anulados y los descartados también cuentan: no se vuelven a generar.
async function ultimoGenerado(client: PoolClient, id: string): Promise<string | null> {
    const { rows: [{ ultimo }] } = await client.query(
        `SELECT GREATEST(
           (SELECT MAX((fecha AT TIME ZONE 'UTC')::date) FROM gastos
            WHERE gasto_fijo_id = $1 AND vencimiento_id IS NULL),
           (SELECT MAX(((datos->>'fecha')::timestamptz AT TIME ZONE 'UTC')::date) FROM registros_anulados
            WHERE tabla = 'gastos' AND restaurado_at IS NULL AND datos->>'gasto_fijo_id' = $1
              AND datos->>'vencimiento_id' IS NULL),
           (SELECT MAX(vencimiento) FROM vencimientos_gasto_fijo WHERE gasto_fijo_id = $1)
         )::text AS ultimo`,
        [id]
    );
    return ultimo;
}

// Cuotas ya registradas de un plan, o con su vencimiento creado aunque no estén
// pagadas. Las anuladas también cuentan: se pueden restaurar.
async function cuotasRegistradas(client: PoolClient, id: string): Promise<number> {
    const { rows: [{ registradas }] } = await client.query(
        `SELECT (SELECT COUNT(*) FROM gastos WHERE gasto_fijo_id = $1 AND numero_cuota IS NOT NULL)::int
              + (SELECT COUNT(*) FROM vencimientos_gasto_fijo
                 WHERE gasto_fijo_id = $1 AND numero_cuota IS NOT NULL)::int
              + (SELECT COUNT(*) FROM registros_anulados
                 WHERE tabla = 'gastos' AND restaurado_at IS NULL AND datos->>'gasto_fijo_id' = $1
                   AND datos->>'numero_cuota' IS NOT NULL)::int AS registradas`,
        [id]
    );
    return registradas;
}

// Lo que se guarda según sea un gasto fijo común o un plan de cuotas. En el
// plan, "monto" queda con el valor de la última cuota (sin centavos de más).
function configuracionDe(parsed: GastoFijoDatos) {
    const { fechaInicio } = parsed;
    if (!parsed.enCuotas || !parsed.cuotas) {
        const { monto, frecuencia, fechaFin } = parsed;
        return { fechaInicio, monto, frecuencia, fechaFin, cuotas: null, montoTotal: null, fechas: [] };
    }
    const fechas = fechasDeCuotas(fechaInicio, parsed.cuotas);
    return {
        fechaInicio,
        monto: importeCuota(parsed.monto, parsed.cuotas, parsed.cuotas),
        frecuencia: 'MENSUAL' as const,
        fechaFin: fechas.at(-1)!,
        cuotas: parsed.cuotas,
        montoTotal: parsed.monto,
        fechas,
    };
}

// Las cuotas con fecha de hoy o anterior las procesa el cron en su próxima
// corrida (si son automáticas, descuentan plata): hay que confirmarlas antes de
// guardar el plan.
function pedirConfirmacion(fechas: string[], hoy: string): ResultadoGastoFijo | null {
    const cuotasVencidas = fechas.filter((fecha) => fecha <= hoy);
    if (cuotasVencidas.length === 0) return null;
    return { ok: false, error: 'El plan tiene cuotas con fecha de hoy o anterior.', cuotasVencidas };
}

export async function crearGastoFijo(
    data: GastoFijoInput,
    confirmarCuotasVencidas = false
): Promise<ResultadoGastoFijo> {
    const parsed = GastoFijoSchema.parse(data);
    const config = configuracionDe(parsed);
    const aviso = confirmarCuotasVencidas ? null : pedirConfirmacion(config.fechas, hoyEnArgentina());
    if (aviso) return aviso;

    // Un plan paga su primera cuota en la fecha de inicio; un gasto fijo común,
    // un período después.
    const proximoVencimiento = config.cuotas ? config.fechaInicio : siguientePago(config.fechaInicio, config);

    await pool.query(
        `INSERT INTO gastos_fijos (nombre, categoria, monto, moneda, frecuencia, fecha_inicio, proximo_vencimiento, origen_fondos, fecha_fin, cuotas, monto_total, modalidad_pago)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::date, $10, $11, $12)`,
        [
            parsed.nombre,
            parsed.categoria,
            config.monto,
            parsed.moneda,
            config.frecuencia,
            config.fechaInicio,
            proximoVencimiento,
            parsed.origenFondos ?? 'CUENTA',
            config.fechaFin,
            config.cuotas,
            config.montoTotal,
            parsed.modalidadPago ?? 'AUTOMATICO',
        ]
    );

    revalidarGastos();
    return { ok: true };
}

// "confirmado": ya se avisó de los gastos posteriores a la finalización (se
// conservan) o de las cuotas vencidas (las va a registrar el cron).
export async function editarGastoFijo(
    id: string,
    data: GastoFijoInput,
    confirmado = false
): Promise<ResultadoGastoFijo> {
    const parsed = GastoFijoSchema.parse(data);
    const resultado = await enTransaccion((client) => editarBloqueado(client, id, parsed, confirmado));
    if (resultado.ok) revalidarGastos();
    return resultado;
}

async function editarBloqueado(
    client: PoolClient,
    id: string,
    parsed: GastoFijoDatos,
    confirmado: boolean
): Promise<ResultadoGastoFijo> {
    const hoy = hoyEnArgentina();
    let bloqueado = await bloquearGastoFijo(client, id);
    if (!bloqueado) return { ok: false, error: 'El gasto fijo ya no existe.' };

    // Cambiar la modalidad nunca mueve la programación ni toca lo ya generado.
    // Al pasar de manual a automático, lo que ya venció sigue siendo manual: se
    // crea ahora como pendiente para que el cron no lo descuente.
    const modalidad = parsed.modalidadPago ?? bloqueado.fila.modalidad_pago;
    if (bloqueado.fila.modalidad_pago === 'MANUAL' && modalidad === 'AUTOMATICO') {
        await generarHasta(client, id, hoy);
        bloqueado = (await bloquearGastoFijo(client, id))!;
    }

    const { fila: actual, calendario } = bloqueado;
    const { periodos } = calendario;
    const config = configuracionDe(parsed);
    const estado = parsed.estado ?? actual.estado;
    validarOrigenFondos(parsed.origenFondos ?? actual.origen_fondos, parsed.moneda);

    const planCambia =
        config.cuotas !== actual.cuotas ||
        (config.cuotas !== null &&
            (config.montoTotal !== Number(actual.monto_total) ||
                parsed.moneda !== actual.moneda ||
                dateToSqlDateString(config.fechaInicio) !== dateToSqlDateString(actual.fecha_inicio)));

    if (config.cuotas && estado === 'FINALIZADO') {
        return { ok: false, error: 'Un plan de cuotas no se finaliza a mano: termina solo con la última cuota.' };
    }
    // Con una cuota registrada, cambiar el plan reescribiría algo que ya pasó.
    if (planCambia && (await cuotasRegistradas(client, id)) > 0) {
        return {
            ok: false,
            error: 'El plan ya tiene cuotas registradas: no se pueden cambiar el total, la moneda, la primera cuota ni la cantidad.',
        };
    }

    if (planCambia && config.cuotas) {
        const primera = config.fechas[0];
        const existentes = await gastosDesde(client, id, primera);
        if (existentes.length > 0) {
            return {
                ok: false,
                error: `Ya hay un gasto registrado el ${formatDate(existentes[0].fecha)}. Para no pagarlo dos veces, la primera cuota tiene que ser posterior al último gasto registrado.`,
            };
        }
        // Los vencimientos descartados también ocupan su fecha: no se repiten.
        const { rowCount: ocupadas } = await client.query(
            'SELECT 1 FROM vencimientos_gasto_fijo WHERE gasto_fijo_id = $1 AND vencimiento >= $2::date LIMIT 1',
            [id, primera]
        );
        if (ocupadas) {
            return { ok: false, error: 'Ya hay vencimientos desde esa fecha: la primera cuota tiene que ser posterior.' };
        }
        if (
            estado !== 'ACTIVO' ||
            periodoEnCurso(periodos, hoy) ||
            config.fechas.some((fecha) => desactivadoEn(periodos, fecha))
        ) {
            return {
                ok: false,
                error: 'Para pasarlo a cuotas tiene que estar activo, y ninguna cuota puede caer en un período desactivado.',
            };
        }
        const aviso = confirmado ? null : pedirConfirmacion(config.fechas, hoy);
        if (aviso) return aviso;
    }

    // Cambiar la fecha de finalización nunca borra gastos: si alguno ya
    // registrado queda después, se avisa y sólo se guarda con confirmación.
    if (!config.cuotas && config.fechaFin && config.fechaFin !== actual.fecha_fin && !confirmado) {
        const finNuevo = config.fechaFin;
        const gastosPosteriores = (await gastosDesde(client, id, finNuevo)).filter((g) => g.fecha > finNuevo);
        if (gastosPosteriores.length > 0) {
            return {
                ok: false,
                error: 'Hay gastos ya registrados después de la fecha de finalización.',
                gastosPosteriores,
            };
        }
    }

    // Al reabrir uno que ya había terminado, los días sin vigencia quedan como
    // un período desactivado. Lo que faltaba de antes de terminar se registra.
    if (
        !config.cuotas &&
        actual.fecha_fin &&
        seReactiva(
            { estado: actual.estado, fechaFin: actual.fecha_fin, periodos },
            { estado, fechaFin: config.fechaFin, periodos },
            hoy
        )
    ) {
        await insertarPeriodo(client, 'gasto_fijo_id', id, periodoSinVigencia(actual.fecha_fin, hoy));
    }

    // proximo_vencimiento sólo cambia si cambió el ciclo o el plan, y nunca
    // vuelve a una fecha ya generada (ver proximoVencimientoAlEditar). Las notas
    // no se tocan: ya no están en el formulario.
    const ultimo = await ultimoGenerado(client, id);
    let proximoVencimiento = proximoVencimientoAlEditar(calendario, config, ultimo !== null);
    if (planCambia && config.cuotas) {
        proximoVencimiento = config.fechaInicio;
    } else if (planCambia) {
        // Un plan sin cuotas generadas que vuelve a ser un gasto común: puede
        // tener pagos de antes de ser un plan.
        const desde = ultimo && new Date(`${ultimo}T00:00:00Z`);
        proximoVencimiento = desde
            ? primerPagoSinRepetir(siguientePago(desde, { fechaInicio: desde, frecuencia: 'MENSUAL' }), 'MENSUAL', config)
            : siguientePago(config.fechaInicio, config);
    }

    await client.query(
        `UPDATE gastos_fijos
     SET nombre = $1, categoria = $2, monto = $3, moneda = $4, frecuencia = $5, fecha_inicio = $6,
         proximo_vencimiento = $7, estado = $8, origen_fondos = COALESCE($9, origen_fondos),
         fecha_fin = $10::date, cuotas = $11, monto_total = $12, modalidad_pago = $13, updated_at = now()
     WHERE id = $14`,
        [
            parsed.nombre,
            parsed.categoria,
            config.monto,
            parsed.moneda,
            config.frecuencia,
            config.fechaInicio,
            proximoVencimiento,
            estado,
            parsed.origenFondos ?? null,
            config.fechaFin,
            config.cuotas,
            config.montoTotal,
            modalidad,
            id,
        ]
    );
    return { ok: true };
}

/**
 * Desactiva el gasto fijo desde "desde" (inclusive, nunca posterior a hoy). Los
 * pagos de ese día en adelante no se generan ni se proyectan; los anteriores
 * sí, aunque el cron todavía no los haya registrado. No toca ningún gasto: si
 * ya hay alguno desde esa fecha, sólo se guarda con confirmación. Un plan de
 * cuotas nunca se desactiva.
 */
export async function desactivarGastoFijo(
    id: string,
    desde: string,
    conservarGastosPosteriores = false
): Promise<ResultadoGastoFijo> {
    const resultado = await enTransaccion(async (client) => {
        const bloqueado = await bloquearGastoFijo(client, id);
        if (!bloqueado) return { ok: false, error: 'El gasto fijo ya no existe.' };
        if (bloqueado.fila.cuotas) return { ok: false, error: PLAN_NO_SE_DESACTIVA };
        const hoy = hoyEnArgentina();
        const error = errorAlDesactivar(vigenciaDe(bloqueado, hoy), desde, hoy);
        if (error) return { ok: false, error };

        const gastosPosteriores = conservarGastosPosteriores ? [] : await gastosDesde(client, id, desde);
        if (gastosPosteriores.length > 0) {
            return { ok: false, error: 'Ya hay gastos o vencimientos desde la fecha de desactivación.', gastosPosteriores };
        }
        await insertarPeriodo(client, 'gasto_fijo_id', id, { desde, hasta: null });
        return { ok: true };
    });

    if (resultado.ok) revalidarGastos();
    return resultado;
}

/**
 * Reactiva el gasto fijo desde "fecha" (puede ser futura). La programación no
 * cambia: el próximo pago es el primero que caiga en esa fecha o después. Si la
 * reactivación todavía no llegó, cambia su fecha.
 */
export async function reactivarGastoFijo(id: string, fecha: string): Promise<ResultadoGastoFijo> {
    const resultado = await enTransaccion(async (client) => {
        const bloqueado = await bloquearGastoFijo(client, id);
        if (!bloqueado) return { ok: false, error: 'El gasto fijo ya no existe.' };
        if (bloqueado.fila.cuotas) return { ok: false, error: PLAN_NO_SE_DESACTIVA };
        const { calendario } = bloqueado;
        const { periodos } = calendario;
        const hoy = hoyEnArgentina();
        const error = errorAlReactivar(vigenciaDe(bloqueado, hoy), fecha, hoy);
        if (error) return { ok: false, error };

        const pendiente = proximoPago({ ...calendario, fechaFin: null });
        const primeraSinGenerar = pendiente && dateToSqlDateString(pendiente);
        await guardarReactivacion(client, 'gasto_fijo_id', id, { periodos, fecha, hoy, primeraSinGenerar });
        await client.query(`UPDATE gastos_fijos SET estado = 'ACTIVO', updated_at = now() WHERE id = $1`, [id]);
        return { ok: true };
    });

    if (resultado.ok) revalidarGastos();
    return resultado;
}

type GastoFijoBloqueado = NonNullable<Awaited<ReturnType<typeof bloquearGastoFijo>>>;

// Qué se paga en una fecha: el importe y, si es un plan, el número de cuota.
function datosDelPago({ fila }: GastoFijoBloqueado, pago: Date) {
    const numero = fila.cuotas ? numeroDeCuota(fila.fecha_inicio, pago) : null;
    const monto = montoDelPago(
        {
            monto: Number(fila.monto),
            montoTotal: fila.monto_total === null ? null : Number(fila.monto_total),
            cuotas: fila.cuotas,
            fechaInicio: fila.fecha_inicio,
        },
        pago
    );
    return { numero, monto };
}

// El único lugar que inserta el gasto de un gasto fijo: lo usan el cron (débito
// automático) y el registro de un pago manual.
async function insertarGastoDelFijo(
    client: PoolClient,
    { fila }: GastoFijoBloqueado,
    pago: {
        numero: number | null;
        monto: number;
        moneda: Moneda;
        fecha: Date;
        origenFondos: OrigenFondos;
        vencimientoId: string | null; // null en un débito automático
    }
) {
    const { numero } = pago;
    const conversion =
        pago.origenFondos === 'ARQ' && pago.moneda === 'USD' ? await conversionDeArq(client, pago) : null;
    await client.query(
        `INSERT INTO gastos (gasto_fijo_id, categoria, descripcion, monto, moneda, fecha, origen_fondos, numero_cuota,
                             vencimiento_id, arq_usdc, arq_ars, arq_cotizacion, arq_cotizacion_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [
            fila.id,
            fila.categoria,
            numero ? `${fila.nombre} (cuota ${numero} de ${fila.cuotas})` : fila.nombre,
            pago.monto,
            pago.moneda,
            pago.fecha,
            pago.origenFondos,
            numero,
            pago.vencimientoId,
            ...columnasDeConversion(conversion),
        ]
    );
}

async function insertarVencimiento(client: PoolClient, bloqueado: GastoFijoBloqueado, pago: Date) {
    const { fila } = bloqueado;
    const { numero, monto } = datosDelPago(bloqueado, pago);
    await client.query(
        `INSERT INTO vencimientos_gasto_fijo (gasto_fijo_id, nombre, vencimiento, monto, moneda, numero_cuota)
         VALUES ($1, $2, $3::date, $4, $5, $6)`,
        [fila.id, fila.nombre, dateToSqlDateString(pago), monto, fila.moneda, numero]
    );
}

async function avanzarProgramacion(client: PoolClient, { fila, calendario }: GastoFijoBloqueado, pago: Date) {
    await client.query(`UPDATE gastos_fijos SET proximo_vencimiento = $1, updated_at = now() WHERE id = $2`, [
        siguientePago(pago, calendario),
        fila.id,
    ]);
}

async function buscarVencimiento(client: PoolClient, gastoFijoId: string, vencimiento: string) {
    const { rows: [fila] } = await client.query(
        `SELECT v.id, v.moneda, v.numero_cuota, v.descartado_at IS NOT NULL AS descartado,
                EXISTS (SELECT 1 FROM gastos g WHERE g.vencimiento_id = v.id) AS pagado
         FROM vencimientos_gasto_fijo v
         WHERE v.gasto_fijo_id = $1 AND v.vencimiento = $2::date`,
        [gastoFijoId, vencimiento]
    );
    return fila as
        | { id: string; moneda: Moneda; numero_cuota: number | null; descartado: boolean; pagado: boolean }
        | undefined;
}

// Procesa el próximo pago si ya llegó y avanza proximo_vencimiento: con débito
// automático registra el gasto en la cuenta configurada; con pago manual crea
// el vencimiento y no descuenta nada. Devuelve null si no corresponde ninguno:
// no está activo, terminó, está desactivado en esa fecha, o todavía no llegó.
// Con la fila bloqueada, dos corridas simultáneas no lo duplican. Además lo
// impiden los índices únicos (vencimiento y numero_cuota), y una fecha que ya
// tiene un vencimiento (pagado, pendiente o descartado) nunca se repite, en
// ninguna de las dos modalidades.
async function procesarProximoPago(
    client: PoolClient,
    id: string,
    hasta: Date
): Promise<'GASTO' | 'VENCIMIENTO' | 'YA_EXISTIA' | null> {
    const bloqueado = await bloquearGastoFijo(client, id);
    const pago = bloqueado?.fila.estado === 'ACTIVO' ? proximoPago(bloqueado.calendario) : null;
    if (!bloqueado || !pago || pago > hasta) return null;
    const { fila } = bloqueado;

    let resultado: 'GASTO' | 'VENCIMIENTO' | 'YA_EXISTIA';
    if (await buscarVencimiento(client, id, dateToSqlDateString(pago))) {
        resultado = 'YA_EXISTIA';
    } else if (fila.modalidad_pago === 'MANUAL') {
        await insertarVencimiento(client, bloqueado, pago);
        resultado = 'VENCIMIENTO';
    } else {
        await insertarGastoDelFijo(client, bloqueado, {
            ...datosDelPago(bloqueado, pago),
            moneda: fila.moneda,
            fecha: pago,
            origenFondos: fila.origen_fondos,
            vencimientoId: null,
        });
        resultado = 'GASTO';
    }
    await avanzarProgramacion(client, bloqueado, pago);
    return resultado;
}

// Para un gasto manual: crea los vencimientos que ya llegaron. Se usa dentro de
// otra transacción, sin esperar al cron.
async function generarHasta(client: PoolClient, id: string, dia: string) {
    while (await procesarProximoPago(client, id, new Date(`${dia}T00:00:00Z`)));
}

/**
 * Registra el pago de un vencimiento manual: recién acá se descuenta la plata.
 * La usan Gastos Fijos y Avisos. Un vencimiento se paga una sola vez: con el
 * gasto fijo bloqueado se comprueba que siga pendiente, y además lo impide el
 * índice único de gastos.vencimiento_id. También acepta el próximo vencimiento
 * antes de su fecha: lo crea, lo paga y avanza la programación, así el cron no
 * lo repite. La moneda y el número de cuota son siempre los del vencimiento.
 */
export async function registrarPagoManual(data: PagoManualInput): Promise<ResultadoGastoFijo> {
    const resultado = PagoManualSchema.safeParse(data);
    if (!resultado.success) return { ok: false, error: resultado.error.issues[0]?.message ?? 'Datos inválidos' };
    const { gastoFijoId, vencimiento, monto, origenFondos } = resultado.data;
    const hoy = hoyEnArgentina();
    const fecha = dateToSqlDateString(resultado.data.fecha);
    if (fecha > hoy) return { ok: false, error: 'La fecha del pago no puede ser futura.' };
    // Antes de la transacción: puede consultar la API.
    if (origenFondos === 'ARQ') await obtenerCotizacionCripto();

    const registrar = () => enTransaccion(async (client) => {
        let bloqueado = await bloquearGastoFijo(client, gastoFijoId);
        if (!bloqueado) return { ok: false, error: 'El gasto fijo ya no existe.' };

        let pendiente = await buscarVencimiento(client, gastoFijoId, vencimiento);
        if (!pendiente && bloqueado.fila.modalidad_pago === 'MANUAL') {
            // Todavía no lo creó el cron: lo que ya venció y, si hace falta, el próximo.
            await generarHasta(client, gastoFijoId, hoy);
            bloqueado = (await bloquearGastoFijo(client, gastoFijoId))!;
            const proximo = bloqueado.fila.estado === 'ACTIVO' ? proximoPago(bloqueado.calendario) : null;
            if (proximo && dateToSqlDateString(proximo) === vencimiento) {
                await procesarProximoPago(client, gastoFijoId, proximo);
            }
            pendiente = await buscarVencimiento(client, gastoFijoId, vencimiento);
        }
        if (!pendiente) return { ok: false, error: 'Ese vencimiento no existe o todavía no se puede pagar.' };
        if (pendiente.pagado) {
            return { ok: false, error: 'Ese vencimiento ya estaba pagado: no se volvió a descontar.' };
        }
        if (pendiente.descartado) return { ok: false, error: 'Ese vencimiento se descartó.' };
        if (esCuentaSoloPesos(origenFondos) && pendiente.moneda !== 'ARS') {
            return { ok: false, error: 'Efectivo y Caja de Ahorro solo admiten gastos en pesos.' };
        }

        await insertarGastoDelFijo(client, bloqueado, {
            numero: pendiente.numero_cuota,
            monto,
            moneda: pendiente.moneda,
            fecha: new Date(`${fecha}T00:00:00Z`),
            origenFondos,
            vencimientoId: pendiente.id,
        });
        return { ok: true };
    });

    let pago: ResultadoGastoFijo;
    try {
        pago = await registrar();
    } catch (error) {
        if (!esSinCotizacionArq(error)) throw error;
        return { ok: false, error: SIN_COTIZACION_ARQ };
    }
    if (pago.ok) revalidarGastos();
    return pago;
}

/**
 * Descarta un vencimiento manual que no hay que pagar (por ejemplo, de un gasto
 * que ya se había desactivado). Queda en el historial con su motivo y no se
 * vuelve a generar. Las cuotas no se descartan: son un compromiso.
 */
export async function descartarVencimiento(
    gastoFijoId: string,
    vencimiento: string,
    motivo: string
): Promise<ResultadoGastoFijo> {
    const parsed = MotivoAnulacionSchema.safeParse(motivo);
    if (!parsed.success) return { ok: false, error: 'Escribí un motivo de entre 3 y 500 caracteres.' };
    if (!z.iso.date().safeParse(vencimiento).success) return { ok: false, error: 'Vencimiento inválido.' };

    const resultado = await enTransaccion(async (client) => {
        const bloqueado = await bloquearGastoFijo(client, gastoFijoId);
        if (!bloqueado) return { ok: false, error: 'El gasto fijo ya no existe.' };
        if (bloqueado.fila.modalidad_pago === 'MANUAL') await generarHasta(client, gastoFijoId, hoyEnArgentina());

        const pendiente = await buscarVencimiento(client, gastoFijoId, vencimiento);
        if (!pendiente || pendiente.pagado || pendiente.descartado) {
            return { ok: false, error: 'Ese vencimiento ya no está pendiente.' };
        }
        if (pendiente.numero_cuota) {
            return { ok: false, error: 'Es una cuota de un plan: no se puede descartar.' };
        }
        await client.query(
            'UPDATE vencimientos_gasto_fijo SET descartado_at = now(), motivo_descarte = $2 WHERE id = $1',
            [pendiente.id, parsed.data]
        );
        return { ok: true };
    });

    if (resultado.ok) revalidarGastos();
    return resultado;
}

// Se llama desde el cron diario (/api/cron/renovar-gastos-fijos): recorre todo
// gasto fijo guardado como ACTIVO cuyo próximo vencimiento ya llegó y procesa
// los pagos que correspondan (uno por período atrasado, con tope): registra el
// gasto si es automático o crea el vencimiento si es manual. Uno terminado o desactivado sólo recibe los de antes que faltaban.
const MAX_CICLOS_CATCH_UP = 24;

export async function renovarGastosFijosVencidos() {
    const hasta = new Date();
    const { rows } = await pool.query<{ id: string; convierte: boolean }>(
        `SELECT id, origen_fondos = 'ARQ' AND moneda = 'USD' AND modalidad_pago = 'AUTOMATICO' AS convierte
         FROM gastos_fijos WHERE estado = 'ACTIVO' AND proximo_vencimiento <= $1`,
        [hasta]
    );
    // Trae la cotización del momento antes de abrir las transacciones. Nunca tira.
    // Si no hay ninguna que sirva, ese débito queda sin registrar (con su error en
    // la respuesta) y se reintenta en la próxima corrida.
    if (rows.some((r) => r.convierte)) await obtenerCotizacionCripto();

    let gastosCreados = 0;
    let vencimientosCreados = 0;
    let renovados = 0;
    const errores: { gastoFijoId: string; error: string }[] = [];

    for (const { id } of rows) {
        let ciclos = 0;
        try {
            while (ciclos < MAX_CICLOS_CATCH_UP) {
                let creado: Awaited<ReturnType<typeof procesarProximoPago>> = null;
                await enTransaccion(async (client) => {
                    creado = await procesarProximoPago(client, id, hasta);
                    return { ok: true };
                });
                // TypeScript no ve la asignación de adentro de la transacción.
                const resultado = creado as Awaited<ReturnType<typeof procesarProximoPago>>;
                if (!resultado) break;
                if (resultado === 'GASTO') gastosCreados++;
                if (resultado === 'VENCIMIENTO') vencimientosCreados++;
                ciclos++;
            }
        } catch (err) {
            errores.push({ gastoFijoId: id, error: err instanceof Error ? err.message : String(err) });
        }
        if (ciclos > 0) renovados++;
    }

    if (renovados > 0) {
        revalidarGastos();
    }

    return { renovados, gastosCreados, vencimientosCreados, errores };
}

// El gasto hereda la moneda del gasto fijo cuando está asociado a uno, igual
// que un pago hereda la del servicio — ver resolverMoneda en pagos/actions.ts.
async function resolverMonedaGasto(gastoFijoId: string | undefined, monedaForm: 'ARS' | 'USD') {
    if (!gastoFijoId) return monedaForm;
    const { rows } = await pool.query(`SELECT moneda FROM gastos_fijos WHERE id = $1`, [gastoFijoId]);
    return rows[0]?.moneda ?? monedaForm;
}

// El schema ya lo valida con la moneda del formulario, pero la moneda real
// puede venir heredada de un gasto fijo (resolverMonedaGasto) — se repite
// acá con la moneda ya resuelta, mismo criterio que el tipoCambio de deudas.
function validarOrigenFondos(origenFondos: OrigenFondos, moneda: 'ARS' | 'USD') {
    if (esCuentaSoloPesos(origenFondos) && moneda !== 'ARS') {
        throw new Error('Efectivo y Caja de Ahorro se llevan en pesos: para un gasto en USD elegí Mercado Pago o ARQ');
    }
}

function revalidarGastos() {
    revalidatePath('/gastos');
    revalidatePath('/gestion');
    revalidatePath('/dashboard');
    refrescarAvisos();
}

// Cuántos días antes del vencimiento se avisa que un gasto suelto parece un
// pago manual pendiente.
const DIAS_PAGO_PARECIDO = 7;

// Un pago manual cargado como gasto suelto no cierra su vencimiento y podría
// descontarse otra vez. Sólo se avisa: nunca se asocia solo.
async function pagoManualParecido(gasto: { descripcion: string; monto: number; moneda: string }) {
    const hasta = sumarDias(hoyEnArgentina(), DIAS_PAGO_PARECIDO);
    const descripcion = gasto.descripcion.toLowerCase();
    for (const gastoFijo of await getGastosFijos()) {
        if (gastoFijo.moneda !== gasto.moneda) continue;
        const nombre = gastoFijo.nombre.toLowerCase();
        const mismoNombre = descripcion.includes(nombre) || nombre.includes(descripcion);
        const pago = pagosPendientes(gastoFijo, hasta).find((p) => mismoNombre || p.monto === gasto.monto);
        if (pago) return { nombre: gastoFijo.nombre, vencimiento: pago.vencimiento };
    }
    return null;
}

export type ResultadoCrearGasto =
    | { ok: true }
    // Sin "parecido", no se pudo registrar.
    | { ok: false; error: string; parecido?: { nombre: string; vencimiento: string } };

// "confirmado": ya se avisó que se parece a un pago manual pendiente, y no lo es.
export async function crearGasto(data: GastoInput, confirmado = false): Promise<ResultadoCrearGasto> {
    const parsed = GastoSchema.parse(data);
    const moneda = await resolverMonedaGasto(parsed.gastoFijoId, parsed.moneda);
    validarOrigenFondos(parsed.origenFondos, moneda);

    const parecido = confirmado ? null : await pagoManualParecido({ ...parsed, moneda });
    if (parecido) {
        return { ok: false, error: 'Se parece a un pago manual pendiente.', parecido };
    }

    const desdeArqEnDolares = parsed.origenFondos === 'ARQ' && moneda === 'USD';
    // Antes de la transacción: puede consultar la API.
    if (desdeArqEnDolares) await obtenerCotizacionCripto();

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const conversion = desdeArqEnDolares ? await conversionDeArq(client, parsed) : null;
        await client.query(
            `INSERT INTO gastos (gasto_fijo_id, categoria, descripcion, monto, moneda, fecha, origen_fondos, notas,
                                 arq_usdc, arq_ars, arq_cotizacion, arq_cotizacion_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
            [
                parsed.gastoFijoId ?? null,
                parsed.categoria,
                parsed.descripcion,
                parsed.monto,
                moneda,
                parsed.fecha,
                parsed.origenFondos,
                parsed.notas ?? null,
                ...columnasDeConversion(conversion),
            ]
        );
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK');
        if (!esSinCotizacionArq(error)) throw error;
        return { ok: false, error: SIN_COTIZACION_ARQ };
    } finally {
        client.release();
    }

    revalidarGastos();
    return { ok: true };
}

// Elimina un gasto fijo que en realidad no se comporta como tal (ej. pagos
// irregulares, no un débito automático mensual como Adobe/hosting). El/los gastos que ya se habían generado a partir de él NO
// se borran: "gasto_fijo_id" tiene ON DELETE SET NULL (ver migración
// crear-tablas-gastos), así que quedan como gastos sueltos en "Registro de
// Gastos", con su monto/fecha/descripción intactos, listos para seguir
// registrando los próximos pagos a mano.
//
// Un plan de cuotas sólo se elimina si no tiene ninguna registrada (ni
// anulada): después es un compromiso en curso. Con la fila bloqueada, el cron
// no puede registrar la primera en el medio. La fila completa, con los gastos
// que tuviera de antes de ser un plan, queda en historial_ediciones.
//
// Uno con vencimientos manuales sin pagar no se elimina: hay que pagarlos o
// descartarlos. Los ya resueltos quedan como historial, sin gasto fijo.
export async function eliminarGastoFijo(id: string): Promise<ResultadoGastoFijo> {
    const resultado = await enTransaccion(async (client) => {
        const bloqueado = await bloquearGastoFijo(client, id);
        if (!bloqueado) return { ok: false, error: 'El gasto fijo ya no existe.' };
        if (bloqueado.fila.modalidad_pago === 'MANUAL') await generarHasta(client, id, hoyEnArgentina());
        const { rowCount: pendientes } = await client.query(
            `SELECT 1 FROM vencimientos_gasto_fijo v
             WHERE v.gasto_fijo_id = $1 AND v.descartado_at IS NULL
               AND NOT EXISTS (SELECT 1 FROM gastos g WHERE g.vencimiento_id = v.id)
             LIMIT 1`,
            [id]
        );
        if (pendientes) {
            return {
                ok: false,
                error: 'Tiene vencimientos sin pagar: registrá su pago o descartalos antes de eliminarlo.',
            };
        }
        if (bloqueado.fila.cuotas) {
            if ((await cuotasRegistradas(client, id)) > 0) {
                return {
                    ok: false,
                    error: 'El plan ya tiene cuotas registradas, así que no se puede eliminar. Si una está mal, corregila o anulala en Historial de Gastos.',
                };
            }
            await client.query(
                `INSERT INTO historial_ediciones (tabla, registro_id, datos_anteriores, datos_nuevos)
                 SELECT 'gastos_fijos', gf.id,
                        to_jsonb(gf) || jsonb_build_object(
                            'periodos', $2::jsonb,
                            'gastos', ARRAY(SELECT g.id FROM gastos g WHERE g.gasto_fijo_id = gf.id)),
                        jsonb_build_object('eliminado', true)
                 FROM gastos_fijos gf WHERE gf.id = $1`,
                [id, JSON.stringify(bloqueado.calendario.periodos)]
            );
        }
        await client.query(`DELETE FROM gastos_fijos WHERE id = $1`, [id]);
        return { ok: true };
    });

    if (resultado.ok) revalidarGastos();
    return resultado;
}

export async function editarGasto(id: string, data: GastoInput) {
    const parsed = GastoSchema.parse(data);
    const moneda = await resolverMonedaGasto(parsed.gastoFijoId, parsed.moneda);
    validarOrigenFondos(parsed.origenFondos, moneda);
    const haciaArq = parsed.origenFondos === 'ARQ';
    // Antes de la transacción: puede consultar la API.
    if (haciaArq) await obtenerCotizacionCripto();

    const client = await pool.connect();
    let resultado: { ok: boolean; error?: string };
    try {
        await client.query('BEGIN');
        resultado = await editarGastoBloqueado(client, id, parsed, moneda);
        await client.query(resultado.ok ? 'COMMIT' : 'ROLLBACK');
    } catch (error) {
        await client.query('ROLLBACK');
        if (!esSinCotizacionArq(error)) throw error;
        return { ok: false, error: SIN_COTIZACION_ARQ };
    } finally {
        client.release();
    }

    if (resultado.ok) revalidarGastos();
    return resultado;
}

// Una cuota o un pago manual se pueden corregir (la moneda es la del gasto
// fijo), pero siguen siendo del mismo gasto fijo. Los demás no se recalculan.
// Si se había convertido en ARQ, conserva la cotización con que se registró: la
// diferencia de importe va a los pesos. Si deja de ser un gasto en dólares de
// ARQ, ya no hay conversión. Si no tenía y la edición lo vuelve un pago en
// dólares de ARQ (o le sube el importe), se reparte como uno nuevo.
async function editarGastoBloqueado(
    client: PoolClient,
    id: string,
    parsed: z.output<typeof GastoSchema>,
    monedaPedida: Moneda
): Promise<{ ok: boolean; error?: string }> {
    const { rows: [actual] } = await client.query(
        `SELECT moneda, monto, origen_fondos, fecha, arq_ars, vencimiento_id, numero_cuota, gasto_fijo_id
         FROM gastos WHERE id = $1 FOR UPDATE`,
        [id]
    );
    if (!actual) return { ok: false, error: 'El gasto ya no está vigente.' };
    const atado = actual.numero_cuota !== null || actual.vencimiento_id !== null;
    if (atado && actual.gasto_fijo_id !== (parsed.gastoFijoId ?? null)) {
        return { ok: false, error: 'Es una cuota o un pago manual: no se puede pasar a otro gasto fijo.' };
    }
    // Un pago manual conserva la moneda de su vencimiento.
    const moneda: Moneda = actual.vencimiento_id === null ? monedaPedida : actual.moneda;

    // La conversión que ya tenía sigue, con su cotización.
    const pesosNuevos = 'ROUND(($4::numeric - LEAST(arq_usdc, $4::numeric)) * arq_cotizacion, 2)';
    const sigue = `(arq_ars IS NOT NULL AND $7::origen_fondos = 'ARQ' AND $5::moneda = 'USD' AND ${pesosNuevos} > 0)`;
    await client.query(
        `UPDATE gastos
         SET gasto_fijo_id = $1, categoria = $2, descripcion = $3, monto = $4::numeric, moneda = $5::moneda, fecha = $6,
             origen_fondos = $7, notas = $8, updated_at = now(),
             arq_usdc = CASE WHEN ${sigue} THEN LEAST(arq_usdc, $4::numeric) END,
             arq_ars = CASE WHEN ${sigue} THEN ${pesosNuevos} END,
             arq_cotizacion = CASE WHEN ${sigue} THEN arq_cotizacion END,
             arq_cotizacion_at = CASE WHEN ${sigue} THEN arq_cotizacion_at END
         WHERE id = $9`,
        [
            parsed.gastoFijoId ?? null,
            parsed.categoria,
            parsed.descripcion,
            parsed.monto,
            moneda,
            parsed.fecha,
            parsed.origenFondos,
            parsed.notas ?? null,
            id,
        ]
    );

    const esPagoDeArq = parsed.origenFondos === 'ARQ' && moneda === 'USD';
    const cambiaLoQueSale =
        actual.origen_fondos !== 'ARQ' ||
        actual.moneda !== 'USD' ||
        parsed.monto > Number(actual.monto) ||
        dateToSqlDateString(parsed.fecha) !== dateToSqlDateString(actual.fecha);
    if (actual.arq_ars === null && esPagoDeArq && cambiaLoQueSale) {
        await client.query(`SELECT pg_advisory_xact_lock(hashtext('gestik:arq'))`);
        // Fuera de ARQ mientras se cuentan los USDC, para no contar el propio gasto.
        await client.query('UPDATE gastos SET origen_fondos = NULL WHERE id = $1', [id]);
        const conversion = await conversionDeArq(client, parsed);
        await client.query(
            `UPDATE gastos SET origen_fondos = 'ARQ', arq_usdc = $2, arq_ars = $3, arq_cotizacion = $4,
                    arq_cotizacion_at = $5 WHERE id = $1`,
            [id, ...columnasDeConversion(conversion)]
        );
    }
    return { ok: true };
}

const MotivoAnulacionSchema = z.string().trim().min(3).max(500);

export async function anularGasto(id: string, motivo: string) {
    const parsed = MotivoAnulacionSchema.safeParse(motivo);
    if (!parsed.success) {
        return { ok: false, error: 'Escribí un motivo de entre 3 y 500 caracteres.' };
    }

    // La fila se archiva y sale de todos los saldos en una misma sentencia. Si
    // era un pago manual, su vencimiento vuelve a quedar pendiente: está pagado
    // sólo mientras exista un gasto vigente con ese vencimiento_id.
    const { rowCount } = await pool.query(
        `WITH anulado AS (
            DELETE FROM gastos WHERE id = $1 RETURNING *
         )
         INSERT INTO registros_anulados (tabla, registro_id, datos, motivo)
         SELECT 'gastos', g.id, to_jsonb(g), $2 FROM anulado g`,
        [id, parsed.data]
    );
    if (!rowCount) return { ok: false, error: 'Ese gasto ya fue anulado o no existe.' };

    revalidarGastos();
    return { ok: true };
}

export async function restaurarGasto(id: string) {
    try {
        // Solo una restauración puede marcar esta fila. Si falla el INSERT,
        // PostgreSQL revierte también la marca de restauración.
        const { rowCount } = await pool.query(
            `WITH restaurado AS (
                UPDATE registros_anulados ra SET restaurado_at = now()
                FROM jsonb_populate_record(
                    NULL::gastos,
                    (SELECT datos FROM registros_anulados WHERE id = $1 AND tabla = 'gastos')
                ) original
                WHERE ra.id = $1 AND ra.tabla = 'gastos' AND ra.restaurado_at IS NULL
                  AND NOT EXISTS (
                      SELECT 1 FROM gastos g
                      WHERE g.fecha = original.fecha
                        AND g.gasto_fijo_id IS NOT DISTINCT FROM original.gasto_fijo_id
                        AND g.descripcion = original.descripcion AND g.categoria = original.categoria
                        AND g.monto = original.monto AND g.moneda = original.moneda
                        AND g.origen_fondos IS NOT DISTINCT FROM original.origen_fondos
                  )
                  -- Un pago manual sólo vuelve si su vencimiento sigue sin pagar ni descartar.
                  AND (original.vencimiento_id IS NULL OR EXISTS (
                      SELECT 1 FROM vencimientos_gasto_fijo v
                      WHERE v.id = original.vencimiento_id AND v.descartado_at IS NULL
                        AND NOT EXISTS (SELECT 1 FROM gastos g WHERE g.vencimiento_id = v.id)
                  ))
                RETURNING ra.datos
             )
             INSERT INTO gastos
             SELECT original.*
             FROM restaurado ra
             CROSS JOIN LATERAL jsonb_populate_record(
                NULL::gastos, ra.datos || jsonb_build_object('updated_at', now())
             ) original`,
            [id]
        );
        if (!rowCount) {
            return {
                ok: false,
                error: 'No se puede restaurar: ya se restauró, hay un gasto vigente igual, o su vencimiento ya se pagó de nuevo o se descartó.',
            };
        }
    } catch (error) {
        const { code } = error as { code?: string };
        if (code === '23503') return { ok: false, error: 'El gasto fijo original ya no existe.' };
        if (code === '23505') return { ok: false, error: 'El gasto ya está vigente o su vencimiento ya está pagado.' };
        throw error;
    }

    revalidarGastos();
    return { ok: true };
}
