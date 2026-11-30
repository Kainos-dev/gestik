// src/features/gastos/actions.ts
'use server';

import { z } from 'zod';
import { pool } from '@/lib/db';
import { revalidatePath } from 'next/cache';
import { GastoFijoSchema, GastoFijoInput, GastoSchema, GastoInput } from './schema';
import { calcularProximoVencimiento } from './services';
import { EstadoGastoFijo, FrecuenciaGasto, OrigenFondos } from './types';
import { dateToSqlDateString } from '@/lib/utils';

export async function crearGastoFijo(data: GastoFijoInput) {
    const parsed = GastoFijoSchema.parse(data);
    const proximoVencimiento = calcularProximoVencimiento(parsed.fechaInicio, parsed.frecuencia);

    await pool.query(
        `INSERT INTO gastos_fijos (nombre, categoria, monto, moneda, frecuencia, fecha_inicio, proximo_vencimiento, notas, origen_fondos)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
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
        ]
    );

    revalidatePath('/gastos');
}

export async function editarGastoFijo(id: string, data: GastoFijoInput) {
    const parsed = GastoFijoSchema.parse(data);

    const { rows } = await pool.query(`SELECT frecuencia, fecha_inicio, proximo_vencimiento, origen_fondos FROM gastos_fijos WHERE id = $1`, [
        id,
    ]);
    const actual = rows[0];
    validarOrigenFondos(parsed.origenFondos ?? actual?.origen_fondos ?? 'CUENTA', parsed.moneda);

    // Mismo criterio que editarServicio (services/actions.ts): sólo se
    // recalcula el próximo vencimiento si cambió lo que determina el ciclo
    // (frecuencia o fecha de inicio). Si sólo se edita monto/nombre/etc., el
    // próximo vencimiento —que fue avanzando con cada gasto generado— queda
    // intacto. Antes cada edición lo pisaba con "fecha_inicio + 1 ciclo", y el
    // cron renovar-gastos-fijos volvía a generar gastos de ciclos ya pagados
    // (gastos duplicados). Se compara por día calendario, no por instante.
    const cambioCiclo =
        !actual ||
        parsed.frecuencia !== actual.frecuencia ||
        dateToSqlDateString(parsed.fechaInicio) !== dateToSqlDateString(new Date(actual.fecha_inicio));

    const proximoVencimiento = cambioCiclo
        ? calcularProximoVencimiento(parsed.fechaInicio, parsed.frecuencia)
        : actual.proximo_vencimiento;

    await pool.query(
        `UPDATE gastos_fijos
     SET nombre = $1, categoria = $2, monto = $3, moneda = $4, frecuencia = $5, fecha_inicio = $6,
         proximo_vencimiento = $7, estado = COALESCE($8, estado), notas = $9, updated_at = now(), origen_fondos = COALESCE($11, origen_fondos)
     WHERE id = $10`,
        [
            parsed.nombre,
            parsed.categoria,
            parsed.monto,
            parsed.moneda,
            parsed.frecuencia,
            parsed.fechaInicio,
            proximoVencimiento,
            parsed.estado,
            parsed.notas ?? null,
            id,
            parsed.origenFondos ?? null,
        ]
    );

    revalidatePath('/gastos');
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
    const nuevoVencimiento = calcularProximoVencimiento(fechaBase, gastoFijo.frecuencia);

    // El cron y el botón del historial pueden coincidir. Solo quien avance este
    // vencimiento genera el gasto, con la cuenta configurada en el gasto fijo.
    const { rowCount } = await pool.query(
        `WITH ciclo AS (
             UPDATE gastos_fijos SET proximo_vencimiento = $1, updated_at = now()
             WHERE id = $2 AND estado = 'ACTIVO' AND frecuencia = $3
               AND date_trunc('milliseconds', proximo_vencimiento) IS NOT DISTINCT FROM $4::timestamptz
               AND date_trunc('milliseconds', fecha_inicio) = $5::timestamptz
             RETURNING *
         )
         INSERT INTO gastos (gasto_fijo_id, categoria, descripcion, monto, moneda, fecha, origen_fondos)
         SELECT id, categoria, nombre, monto, moneda, $6, origen_fondos FROM ciclo`,
        [nuevoVencimiento, gastoFijo.id, gastoFijo.frecuencia, gastoFijo.proximo_vencimiento, gastoFijo.fecha_inicio, fechaBase]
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
        return { ok: false, error: 'El período del gasto fijo cambió. Actualizá la página y volvé a intentar.' };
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
        `SELECT id, estado, fecha_inicio, proximo_vencimiento, frecuencia FROM gastos_fijos WHERE estado = 'ACTIVO' AND proximo_vencimiento <= now()`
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

    revalidatePath('/gastos');
    revalidatePath('/gestion');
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
