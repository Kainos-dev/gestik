// src/features/gastos/actions.ts
'use server';

import { z } from 'zod';
import type { PoolClient } from 'pg';
import { pool } from '@/lib/db';
import { revalidatePath } from 'next/cache';
import { GastoFijoSchema, GastoFijoInput, GastoFijoDatos, GastoSchema, GastoInput } from './schema';
import {
    CalendarioGastoFijo,
    periodoSinVigencia,
    proximoPago,
    proximoVencimientoAlEditar,
    siguientePago,
} from './calendario';
import { PLAN_NO_SE_DESACTIVA, fechasDeCuotas, importeCuota, montoDelPago, numeroDeCuota } from './cuotas';
import { GastoPosterior, OrigenFondos, ResultadoGastoFijo } from './types';
import { estadoEfectivo, hoyEnArgentina, seReactiva } from '@/features/services/calendario';
import { guardarReactivacion, insertarPeriodo, leerPeriodos } from '@/features/vigencia/db';
import {
    desactivadoEn,
    errorAlDesactivar,
    errorAlReactivar,
    periodoEnCurso,
    type Vigencia,
} from '@/features/vigencia/periodos';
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

// Gastos ya registrados de un gasto fijo desde un día (inclusive).
async function gastosDesde(client: PoolClient, id: string, dia: string): Promise<GastoPosterior[]> {
    const { rows } = await client.query(
        `SELECT id, to_char(fecha AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS fecha, monto, moneda
         FROM gastos
         WHERE gasto_fijo_id = $1 AND (gastos.fecha AT TIME ZONE 'UTC')::date >= $2::date
         ORDER BY gastos.fecha`,
        [id, dia]
    );
    return rows.map((r) => ({ ...r, monto: Number(r.monto) }));
}

// Cuotas ya registradas de un plan. Las anuladas también cuentan: se pueden restaurar.
async function cuotasRegistradas(client: PoolClient, id: string): Promise<number> {
    const { rows: [{ registradas }] } = await client.query(
        `SELECT (SELECT COUNT(*) FROM gastos WHERE gasto_fijo_id = $1 AND numero_cuota IS NOT NULL)::int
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

// Las cuotas con fecha de hoy o anterior las registra el cron en su próxima
// corrida y descuentan plata: hay que confirmarlas antes de guardar el plan.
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
        `INSERT INTO gastos_fijos (nombre, categoria, monto, moneda, frecuencia, fecha_inicio, proximo_vencimiento, origen_fondos, fecha_fin, cuotas, monto_total)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::date, $10, $11)`,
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
    const bloqueado = await bloquearGastoFijo(client, id);
    if (!bloqueado) return { ok: false, error: 'El gasto fijo ya no existe.' };
    const { fila: actual, calendario } = bloqueado;
    const { periodos } = calendario;
    const hoy = hoyEnArgentina();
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

    // proximo_vencimiento sólo cambia si cambió el ciclo o el plan: antes cada
    // edición lo pisaba con "fecha_inicio + 1 ciclo" y el cron volvía a generar
    // gastos ya pagados. Las notas no se tocan: ya no están en el formulario.
    let proximoVencimiento = proximoVencimientoAlEditar(calendario, config);
    if (planCambia) proximoVencimiento = config.cuotas ? config.fechaInicio : siguientePago(config.fechaInicio, config);

    await client.query(
        `UPDATE gastos_fijos
     SET nombre = $1, categoria = $2, monto = $3, moneda = $4, frecuencia = $5, fecha_inicio = $6,
         proximo_vencimiento = $7, estado = $8, origen_fondos = COALESCE($9, origen_fondos),
         fecha_fin = $10::date, cuotas = $11, monto_total = $12, updated_at = now()
     WHERE id = $13`,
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
            return { ok: false, error: 'Hay gastos ya registrados desde la fecha de desactivación.', gastosPosteriores };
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

// Registra el próximo pago si ya llegó y avanza proximo_vencimiento. Devuelve
// ok: false si no corresponde ninguno: no está activo, terminó, está
// desactivado en esa fecha, o todavía no llegó. Usa la cuenta configurada en el
// gasto fijo. Con la fila bloqueada, dos corridas simultáneas no lo duplican (y
// en un plan, además, lo impide el índice único de numero_cuota).
async function registrarProximoPago(client: PoolClient, id: string, hasta: Date): Promise<ResultadoGastoFijo> {
    const bloqueado = await bloquearGastoFijo(client, id);
    const pago = bloqueado?.fila.estado === 'ACTIVO' ? proximoPago(bloqueado.calendario) : null;
    if (!bloqueado || !pago || pago > hasta) return { ok: false, error: 'No hay pagos para registrar.' };
    const { fila, calendario } = bloqueado;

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
    await client.query(
        `INSERT INTO gastos (gasto_fijo_id, categoria, descripcion, monto, moneda, fecha, origen_fondos, numero_cuota)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
            id,
            fila.categoria,
            numero ? `${fila.nombre} (cuota ${numero} de ${fila.cuotas})` : fila.nombre,
            monto,
            fila.moneda,
            pago,
            fila.origen_fondos,
            numero,
        ]
    );
    await client.query(`UPDATE gastos_fijos SET proximo_vencimiento = $1, updated_at = now() WHERE id = $2`, [
        siguientePago(pago, calendario),
        id,
    ]);
    return { ok: true };
}

// Se llama desde el cron diario (/api/cron/renovar-gastos-fijos): recorre todo
// gasto fijo guardado como ACTIVO cuyo próximo vencimiento ya llegó y registra
// los pagos que correspondan (uno por período atrasado, con tope). Uno
// terminado o desactivado sólo recibe los de antes que faltaban.
const MAX_CICLOS_CATCH_UP = 24;

export async function renovarGastosFijosVencidos() {
    const hasta = new Date();
    const { rows } = await pool.query<{ id: string }>(
        `SELECT id FROM gastos_fijos WHERE estado = 'ACTIVO' AND proximo_vencimiento <= $1`,
        [hasta]
    );

    let gastosCreados = 0;
    let renovados = 0;
    const errores: { gastoFijoId: string; error: string }[] = [];

    for (const { id } of rows) {
        let ciclos = 0;
        try {
            while (
                ciclos < MAX_CICLOS_CATCH_UP &&
                (await enTransaccion((client) => registrarProximoPago(client, id, hasta))).ok
            ) {
                ciclos++;
            }
        } catch (err) {
            errores.push({ gastoFijoId: id, error: err instanceof Error ? err.message : String(err) });
        }
        gastosCreados += ciclos;
        if (ciclos > 0) renovados++;
    }

    if (gastosCreados > 0) {
        revalidarGastos();
    }

    return { renovados, gastosCreados, errores };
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
    if (origenFondos === 'CAJA_AHORRO' && moneda !== 'ARS') {
        throw new Error('La caja de ahorro es en pesos: para un gasto en USD elegí Mercado Pago o ARQ');
    }
}

function revalidarGastos() {
    revalidatePath('/gastos');
    revalidatePath('/gestion');
    revalidatePath('/dashboard');
}

export async function crearGasto(data: GastoInput) {
    const parsed = GastoSchema.parse(data);
    const moneda = await resolverMonedaGasto(parsed.gastoFijoId, parsed.moneda);
    validarOrigenFondos(parsed.origenFondos, moneda);

    await pool.query(
        `INSERT INTO gastos (gasto_fijo_id, categoria, descripcion, monto, moneda, fecha, origen_fondos, notas)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
            parsed.gastoFijoId ?? null,
            parsed.categoria,
            parsed.descripcion,
            parsed.monto,
            moneda,
            parsed.fecha,
            parsed.origenFondos,
            parsed.notas ?? null,
        ]
    );

    revalidarGastos();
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
export async function eliminarGastoFijo(id: string): Promise<ResultadoGastoFijo> {
    const resultado = await enTransaccion(async (client) => {
        const bloqueado = await bloquearGastoFijo(client, id);
        if (!bloqueado) return { ok: false, error: 'El gasto fijo ya no existe.' };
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

    // Una cuota registrada se puede corregir (la moneda es la del plan), pero
    // sigue siendo la misma cuota del mismo plan. Las demás no se recalculan.
    const { rowCount } = await pool.query(
        `UPDATE gastos
     SET gasto_fijo_id = $1, categoria = $2, descripcion = $3, monto = $4, moneda = $5, fecha = $6,
         origen_fondos = $7, notas = $8, updated_at = now()
     WHERE id = $9
       AND (numero_cuota IS NULL OR gasto_fijo_id IS NOT DISTINCT FROM $1)`,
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

    if (!rowCount) {
        const { rowCount: existe } = await pool.query('SELECT 1 FROM gastos WHERE id = $1', [id]);
        return {
            ok: false,
            error: existe
                ? 'Es una cuota de un plan: no se puede pasar a otro gasto fijo.'
                : 'El gasto ya no está vigente.',
        };
    }

    revalidarGastos();
    return { ok: true };
}

const MotivoAnulacionSchema = z.string().trim().min(3).max(500);

export async function anularGasto(id: string, motivo: string) {
    const parsed = MotivoAnulacionSchema.safeParse(motivo);
    if (!parsed.success) {
        return { ok: false, error: 'Escribí un motivo de entre 3 y 500 caracteres.' };
    }

    // La fila se archiva y sale de todos los saldos en una misma sentencia.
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
            return { ok: false, error: 'El gasto ya fue restaurado, no existe o hay un gasto vigente igual.' };
        }
    } catch (error) {
        const { code } = error as { code?: string };
        if (code === '23503') return { ok: false, error: 'El gasto fijo original ya no existe.' };
        if (code === '23505') return { ok: false, error: 'El gasto ya está vigente.' };
        throw error;
    }

    revalidarGastos();
    return { ok: true };
}
