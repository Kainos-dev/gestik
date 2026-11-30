// src/features/gastos/actions.ts
'use server';

import { z } from 'zod';
import type { PoolClient } from 'pg';
import { pool } from '@/lib/db';
import { revalidatePath } from 'next/cache';
import { GastoFijoSchema, GastoFijoInput, GastoFijoDatos, GastoSchema, GastoInput } from './schema';
import { CalendarioGastoFijo, proximoPago, proximoVencimientoAlEditar, seReabre, siguientePago } from './calendario';
import { EstadoGastoFijo, FrecuenciaGasto, OrigenFondos, ResultadoGastoFijo } from './types';
import { hoyEnArgentina } from '@/features/services/calendario';
import { dateToSqlDateString, formatDate } from '@/lib/utils';

export async function crearGastoFijo(data: GastoFijoInput) {
    const parsed = GastoFijoSchema.parse(data);
    const proximoVencimiento = siguientePago(parsed.fechaInicio, parsed);

    await pool.query(
        `INSERT INTO gastos_fijos (nombre, categoria, monto, moneda, frecuencia, fecha_inicio, proximo_vencimiento, notas, origen_fondos, fecha_fin)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::date)`,
        [
            parsed.nombre,
            parsed.categoria,
            parsed.monto,
            parsed.moneda,
            parsed.frecuencia,
            parsed.fechaInicio,
            proximoVencimiento,
            parsed.notas ?? null,
            parsed.origenFondos ?? 'CUENTA',
            parsed.fechaFin,
        ]
    );

    revalidarGastos();
}

export async function editarGastoFijo(
    id: string,
    data: GastoFijoInput,
    conservarGastosPosteriores = false
): Promise<ResultadoGastoFijo> {
    const parsed = GastoFijoSchema.parse(data);

    // Con la fila bloqueada, el cron y "Registrar del mes" no pueden avanzar el
    // vencimiento ni generar un gasto en el medio de esta edición.
    const client = await pool.connect();
    let resultado: ResultadoGastoFijo;
    try {
        await client.query('BEGIN');
        resultado = await editarBloqueado(client, id, parsed, conservarGastosPosteriores);
        await client.query(resultado.ok ? 'COMMIT' : 'ROLLBACK');
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }

    if (resultado.ok) revalidarGastos();
    return resultado;
}

async function editarBloqueado(
    client: PoolClient,
    id: string,
    parsed: GastoFijoDatos,
    conservarGastosPosteriores: boolean
): Promise<ResultadoGastoFijo> {
    const { rows: [actual] } = await client.query(
        `SELECT frecuencia, fecha_inicio, proximo_vencimiento, origen_fondos, estado, fecha_fin::text AS fecha_fin
         FROM gastos_fijos WHERE id = $1 FOR UPDATE`,
        [id]
    );
    if (!actual) return { ok: false, error: 'El gasto fijo ya no existe.' };
    validarOrigenFondos(parsed.origenFondos ?? actual.origen_fondos, parsed.moneda);

    // Cambiar la fecha de finalización nunca borra gastos: si alguno ya
    // registrado queda después, se avisa y sólo se guarda con confirmación.
    if (parsed.fechaFin && parsed.fechaFin !== actual.fecha_fin && !conservarGastosPosteriores) {
        const { rows } = await client.query(
            `SELECT id, to_char(fecha AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS fecha, monto, moneda
             FROM gastos
             WHERE gasto_fijo_id = $1 AND (gastos.fecha AT TIME ZONE 'UTC')::date > $2::date
             ORDER BY gastos.fecha`,
            [id, parsed.fechaFin]
        );
        if (rows.length > 0) {
            return {
                ok: false,
                error: 'Hay gastos ya registrados después de la fecha de finalización.',
                gastosPosteriores: rows.map((r) => ({ ...r, monto: Number(r.monto) })),
            };
        }
    }

    const calendario: CalendarioGastoFijo = {
        fechaInicio: actual.fecha_inicio,
        frecuencia: actual.frecuencia,
        proximoVencimiento: actual.proximo_vencimiento,
        fechaFin: actual.fecha_fin,
    };
    const hoy = hoyEnArgentina();

    // Al reabrir uno que ya terminó se saltean los períodos hasta hoy. Si
    // todavía le faltaba un pago de antes de terminar, se perdería: primero
    // hay que registrarlo.
    if (actual.estado === 'ACTIVO' && seReabre(actual.fecha_fin, parsed.fechaFin, hoy)) {
        const pendiente = proximoPago(calendario);
        if (pendiente) {
            return {
                ok: false,
                error: `Falta registrar el pago del ${formatDate(pendiente)}. Registralo con "Registrar del mes" y después cambiá la fecha.`,
            };
        }
    }

    // proximoVencimientoAlEditar sólo recalcula si cambió el ciclo o si se
    // reabre: antes cada edición lo pisaba con "fecha_inicio + 1 ciclo" y el
    // cron volvía a generar gastos ya pagados.
    await client.query(
        `UPDATE gastos_fijos
     SET nombre = $1, categoria = $2, monto = $3, moneda = $4, frecuencia = $5, fecha_inicio = $6,
         proximo_vencimiento = $7, estado = COALESCE($8, estado), notas = $9, updated_at = now(), origen_fondos = COALESCE($11, origen_fondos),
         fecha_fin = $12::date
     WHERE id = $10`,
        [
            parsed.nombre,
            parsed.categoria,
            parsed.monto,
            parsed.moneda,
            parsed.frecuencia,
            parsed.fechaInicio,
            proximoVencimientoAlEditar(calendario, parsed, hoy),
            parsed.estado,
            parsed.notas ?? null,
            id,
            parsed.origenFondos ?? null,
            parsed.fechaFin,
        ]
    );
    return { ok: true };
}

interface CicloGastoFijo {
    id: string;
    estado: EstadoGastoFijo;
    fecha_inicio: Date;
    proximo_vencimiento: Date | null;
    frecuencia: FrecuenciaGasto;
}

async function renovarUnCicloGasto(gastoFijo: CicloGastoFijo): Promise<Date | null> {
    const fechaBase = gastoFijo.proximo_vencimiento ?? gastoFijo.fecha_inicio;
    const nuevoVencimiento = siguientePago(fechaBase, {
        fechaInicio: gastoFijo.fecha_inicio,
        frecuencia: gastoFijo.frecuencia,
    });

    // El cron y el botón del historial pueden coincidir. Solo quien avance este
    // vencimiento genera el gasto, con la cuenta configurada en el gasto fijo.
    // Nunca se genera uno posterior a la fecha de finalización (inclusive).
    const { rowCount } = await pool.query(
        `WITH ciclo AS (
             UPDATE gastos_fijos SET proximo_vencimiento = $1, updated_at = now()
             WHERE id = $2 AND estado = 'ACTIVO' AND frecuencia = $3
               AND date_trunc('milliseconds', proximo_vencimiento) IS NOT DISTINCT FROM $4::timestamptz
               AND date_trunc('milliseconds', fecha_inicio) = $5::timestamptz
               AND (fecha_fin IS NULL OR $7::date <= fecha_fin)
             RETURNING *
         )
         INSERT INTO gastos (gasto_fijo_id, categoria, descripcion, monto, moneda, fecha, origen_fondos)
         SELECT id, categoria, nombre, monto, moneda, $6, origen_fondos FROM ciclo`,
        [nuevoVencimiento, gastoFijo.id, gastoFijo.frecuencia, gastoFijo.proximo_vencimiento, gastoFijo.fecha_inicio, fechaBase, dateToSqlDateString(fechaBase)]
    );
    return rowCount ? nuevoVencimiento : null;
}

export async function registrarGastoDelMes(gastoFijoId: string, vencimientoEsperado: Date | null) {
    const { rows: [gastoFijo] } = await pool.query<CicloGastoFijo>(
        `SELECT id, estado, fecha_inicio, proximo_vencimiento, frecuencia FROM gastos_fijos WHERE id = $1`,
        [gastoFijoId]
    );
    if (!gastoFijo || gastoFijo.estado !== 'ACTIVO'
        || gastoFijo.proximo_vencimiento?.getTime() !== vencimientoEsperado?.getTime()
        || !(await renovarUnCicloGasto(gastoFijo))) {
        return { ok: false, error: 'El período del gasto fijo cambió o ya no tiene más pagos. Actualizá la página y volvé a intentar.' };
    }

    revalidarGastos();
    return { ok: true };
}

// Se llama desde el cron diario (/api/cron/renovar-gastos-fijos): recorre
// todo gasto fijo ACTIVO cuyo próximo vencimiento ya llegó y genera el/los
// gasto(s) correspondientes — mismo patrón (incluido el catch-up) que
// renovarServiciosVencidos en services/actions.ts.
const MAX_CICLOS_CATCH_UP = 24;

export async function renovarGastosFijosVencidos() {
    const { rows } = await pool.query<CicloGastoFijo>(
        `SELECT id, estado, fecha_inicio, proximo_vencimiento, frecuencia FROM gastos_fijos WHERE estado = 'ACTIVO' AND proximo_vencimiento <= now()
           AND (fecha_fin IS NULL OR (proximo_vencimiento AT TIME ZONE 'UTC')::date <= fecha_fin)`
    );

    let gastosCreados = 0;
    const errores: { gastoFijoId: string; error: string }[] = [];
    const renovados: string[] = [];

    for (const gastoFijo of rows) {
        try {
            let vencimiento = gastoFijo.proximo_vencimiento;
            let ciclos = 0;

            while (vencimiento && vencimiento.getTime() <= Date.now() && ciclos < MAX_CICLOS_CATCH_UP) {
                vencimiento = await renovarUnCicloGasto({ ...gastoFijo, proximo_vencimiento: vencimiento });
                if (!vencimiento) break;
                gastosCreados++;
                ciclos++;
            }

            if (ciclos > 0) renovados.push(gastoFijo.id);
        } catch (err) {
            errores.push({ gastoFijoId: gastoFijo.id, error: err instanceof Error ? err.message : String(err) });
        }
    }

    if (gastosCreados > 0) {
        revalidarGastos();
    }

    return { renovados: renovados.length, gastosCreados, errores };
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

// Elimina un gasto fijo que en realidad no se comporta como tal (ej. cuotas
// que se pagan de forma irregular, no un débito automático mensual como
// Adobe/hosting). El/los gastos que ya se habían generado a partir de él NO
// se borran: "gasto_fijo_id" tiene ON DELETE SET NULL (ver migración
// crear-tablas-gastos), así que quedan como gastos sueltos en "Registro de
// Gastos", con su monto/fecha/descripción intactos, listos para seguir
// registrando los próximos pagos a mano.
export async function eliminarGastoFijo(id: string) {
    await pool.query(`DELETE FROM gastos_fijos WHERE id = $1`, [id]);

    revalidarGastos();
}

export async function editarGasto(id: string, data: GastoInput) {
    const parsed = GastoSchema.parse(data);
    const moneda = await resolverMonedaGasto(parsed.gastoFijoId, parsed.moneda);
    validarOrigenFondos(parsed.origenFondos, moneda);

    const { rowCount } = await pool.query(
        `UPDATE gastos
     SET gasto_fijo_id = $1, categoria = $2, descripcion = $3, monto = $4, moneda = $5, fecha = $6,
         origen_fondos = $7, notas = $8, updated_at = now()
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

    if (!rowCount) return { ok: false, error: 'El gasto ya no está vigente.' };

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
