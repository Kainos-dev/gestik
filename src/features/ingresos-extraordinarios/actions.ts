// src/features/ingresos-extraordinarios/actions.ts
'use server';

import { z } from 'zod';
import { revalidatePath } from 'next/cache';
import type { PoolClient } from 'pg';
import { pool } from '@/lib/db';
import { refrescarAvisos } from '@/features/avisos/refrescar';
import { esCuentaSoloPesos } from '@/features/gastos/schema';
import { hoyEnArgentina } from '@/features/services/calendario';
import {
    CobroExtraordinarioSchema,
    IngresoExtraordinarioSchema,
    type CobroExtraordinarioInput,
    type IngresoExtraordinarioInput,
} from './schema';
import { calcularCalendario, equivalenteEnMonedaDelIngreso, validarImporteDeCobro } from './services';
import { resolverCotizacionBlue } from '@/lib/cotizacion-dolar';

// Devuelven un resultado en vez de tirar: en producción Next.js reemplaza el
// mensaje de un error tirado en un server action por uno genérico.
export type Resultado = { ok: true; id?: string } | { ok: false; error: string };

const VENTANA_DUPLICADO = '2 minutes';

const MotivoSchema = z
    .string({ error: 'Escribí el motivo' })
    .trim()
    .min(3, 'Escribí el motivo (al menos 3 caracteres)')
    .max(500, 'El motivo es demasiado largo');

function revalidar() {
    revalidatePath('/pagos');
    revalidatePath('/dashboard');
    revalidatePath('/gestion');
    revalidatePath('/panel');
    refrescarAvisos();
}

const CODIGO_DUPLICADO = '23505';
const EFECTIVO_SOLO_PESOS =
    'Efectivo y Caja de Ahorro se llevan en pesos: para un ingreso en dólares elegí ARQ (queda en USDC) o Mercado Pago.';

// Tolerancia de un centavo al comparar lo que falta cobrar.
const centavos = (n: number | string) => Math.round(Number(n) * 100);

async function ingresoBloqueado(client: PoolClient, id: string) {
    const { rows } = await client.query(
        `SELECT id, moneda, modalidad, monto_total, anulado_at, updated_at::text AS version,
                COALESCE((SELECT SUM(monto) FROM ingresos_extraordinarios_cobros WHERE ingreso_id = ie.id), 0) AS cobrado
         FROM ingresos_extraordinarios ie WHERE id = $1 FOR UPDATE`,
        [id]
    );
    return rows[0] as
        | { id: string; moneda: 'ARS' | 'USD'; modalidad: string; monto_total: string; anulado_at: Date | null; version: string; cobrado: string }
        | undefined;
}

// ─── Crear y editar el ingreso (la deuda) ───────────────────────────────────
//
// Crear un ingreso extraordinario NUNCA acredita dinero en una cuenta: sólo
// registra lo que nos deben. El dinero entra recién con registrarCobroExtraordinario.

export async function crearIngresoExtraordinario(data: IngresoExtraordinarioInput): Promise<Resultado> {
    const resultado = IngresoExtraordinarioSchema.safeParse(data);
    if (!resultado.success) return { ok: false, error: resultado.error.issues[0]?.message ?? 'Datos inválidos' };
    const d = resultado.data;

    let calendario;
    try {
        calendario = calcularCalendario(d.modalidad, d.montoTotal, {
            fechaVencimiento: d.fechaVencimiento,
            cuotas: d.cuotas,
            fechaPrimeraCuota: d.fechaPrimeraCuota,
        });
    } catch (error) {
        return { ok: false, error: (error as Error).message };
    }
    if (calendario.some((c) => !(c.monto >= 0.01))) return { ok: false, error: 'El importe es demasiado chico para esa cantidad de cuotas' };

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query(`SELECT pg_advisory_xact_lock(hashtext('ingreso-extraordinario:crear'))`);
        const duplicado = await client.query(
            `SELECT 1 FROM ingresos_extraordinarios
             WHERE lower(btrim(persona)) = lower(btrim($1)) AND lower(btrim(concepto)) = lower(btrim($2))
               AND monto_total = $3 AND moneda = $4 AND modalidad = $5 AND anulado_at IS NULL
               AND created_at > now() - $6::interval LIMIT 1`,
            [d.persona, d.concepto, d.montoTotal, d.moneda, d.modalidad, VENTANA_DUPLICADO]
        );
        if (duplicado.rowCount) {
            await client.query('ROLLBACK');
            return { ok: false, error: 'Ese mismo ingreso extraordinario se cargó hace instantes. Revisá la lista antes de cargarlo de nuevo.' };
        }
        const { rows } = await client.query(
            `INSERT INTO ingresos_extraordinarios (persona, concepto, categoria, monto_total, moneda, modalidad, notas)
             VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
            [d.persona, d.concepto, d.categoria, d.montoTotal, d.moneda, d.modalidad, d.notas ?? null]
        );
        for (const c of calendario) {
            await client.query(
                `INSERT INTO ingresos_extraordinarios_cuotas (ingreso_id, numero, fecha, monto) VALUES ($1, $2, $3, $4)`,
                [rows[0].id, c.numero, c.fecha, c.monto]
            );
        }
        await client.query('COMMIT');
        revalidar();
        return { ok: true, id: rows[0].id };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Error al crear el ingreso extraordinario:', error);
        return { ok: false, error: 'Ocurrió un error al guardar el ingreso extraordinario' };
    } finally {
        client.release();
    }
}

const ERROR_CON_COBROS =
    'Ya tiene cobros registrados: sólo se pueden cambiar la persona, el concepto, la categoría y las notas (y, según la modalidad, el vencimiento o el importe sin vencimiento). Para cambiar el resto, anulá antes los cobros.';

export async function editarIngresoExtraordinario(id: string, version: string, data: IngresoExtraordinarioInput): Promise<Resultado> {
    const resultado = IngresoExtraordinarioSchema.safeParse(data);
    if (!resultado.success) return { ok: false, error: resultado.error.issues[0]?.message ?? 'Datos inválidos' };
    const d = resultado.data;

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const actual = await ingresoBloqueado(client, id);
        if (!actual || actual.anulado_at) {
            await client.query('ROLLBACK');
            return { ok: false, error: 'El ingreso no existe o está anulado' };
        }
        if (actual.version !== version) {
            await client.query('ROLLBACK');
            return { ok: false, error: 'El ingreso cambió mientras lo editabas. Volvé a abrirlo.' };
        }
        const { rows: cuotasActuales } = await client.query(
            `SELECT numero, fecha::text AS fecha, monto FROM ingresos_extraordinarios_cuotas WHERE ingreso_id = $1 ORDER BY numero`, [id]
        );
        const conCobros = centavos(actual.cobrado) > 0;

        let calendario;
        try {
            calendario = calcularCalendario(d.modalidad, d.montoTotal, {
                fechaVencimiento: d.fechaVencimiento, cuotas: d.cuotas, fechaPrimeraCuota: d.fechaPrimeraCuota,
            });
        } catch (error) {
            await client.query('ROLLBACK');
            return { ok: false, error: (error as Error).message };
        }
        if (calendario.some((c) => !(c.monto >= 0.01))) {
            await client.query('ROLLBACK');
            return { ok: false, error: 'El importe es demasiado chico para esa cantidad de cuotas' };
        }

        if (conCobros) {
            // Estructura congelada: la moneda y la modalidad no cambian, y sólo se mueve lo que no rompe los cobros.
            const mismoCalendario =
                calendario.length === cuotasActuales.length &&
                calendario.every((c, i) => c.fecha === cuotasActuales[i].fecha && centavos(c.monto) === centavos(cuotasActuales[i].monto));
            const soloVencimiento =
                d.modalidad === 'PAGO_UNICO' && centavos(d.montoTotal) === centavos(actual.monto_total);
            const sinVencimientoValido = d.modalidad === 'SIN_VENCIMIENTO' && centavos(d.montoTotal) >= centavos(actual.cobrado);
            if (
                d.moneda !== actual.moneda || d.modalidad !== actual.modalidad ||
                !(mismoCalendario || soloVencimiento || sinVencimientoValido)
            ) {
                await client.query('ROLLBACK');
                return { ok: false, error: ERROR_CON_COBROS };
            }
        }

        await client.query(
            `INSERT INTO historial_ediciones (tabla, registro_id, datos_anteriores, datos_nuevos)
             SELECT 'ingresos_extraordinarios', ie.id,
                    to_jsonb(ie) || jsonb_build_object('cuotas', (SELECT COALESCE(jsonb_agg(to_jsonb(q) ORDER BY q.numero), '[]') FROM ingresos_extraordinarios_cuotas q WHERE q.ingreso_id = ie.id)),
                    '{}'::jsonb
             FROM ingresos_extraordinarios ie WHERE ie.id = $1`,
            [id]
        );
        await client.query(
            `UPDATE ingresos_extraordinarios
             SET persona = $2, concepto = $3, categoria = $4, monto_total = $5, moneda = $6, modalidad = $7, notas = $8, updated_at = now()
             WHERE id = $1`,
            [id, d.persona, d.concepto, d.categoria, d.montoTotal, d.moneda, d.modalidad, d.notas ?? null]
        );
        await client.query(`DELETE FROM ingresos_extraordinarios_cuotas WHERE ingreso_id = $1`, [id]);
        for (const c of calendario) {
            await client.query(
                `INSERT INTO ingresos_extraordinarios_cuotas (ingreso_id, numero, fecha, monto) VALUES ($1, $2, $3, $4)`,
                [id, c.numero, c.fecha, c.monto]
            );
        }
        await client.query(
            `UPDATE historial_ediciones SET datos_nuevos = (
                 SELECT to_jsonb(ie) || jsonb_build_object('cuotas', (SELECT COALESCE(jsonb_agg(to_jsonb(q) ORDER BY q.numero), '[]') FROM ingresos_extraordinarios_cuotas q WHERE q.ingreso_id = ie.id))
                 FROM ingresos_extraordinarios ie WHERE ie.id = $1)
             WHERE id = (SELECT id FROM historial_ediciones WHERE tabla = 'ingresos_extraordinarios' AND registro_id = $1 ORDER BY editado_at DESC LIMIT 1)`,
            [id]
        );
        await client.query('COMMIT');
        revalidar();
        return { ok: true, id };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Error al editar el ingreso extraordinario:', error);
        return { ok: false, error: 'Ocurrió un error al guardar el ingreso extraordinario' };
    } finally {
        client.release();
    }
}

/**
 * Anular = baja lógica reversible: la fila queda (con motivo) y deja de contar
 * en todo. No se puede anular con cobros vigentes: primero se anulan los cobros,
 * así el dinero ya acreditado en las cuentas se revierte de forma explícita.
 */
export async function anularIngresoExtraordinario(id: string, motivo: string): Promise<Resultado> {
    const motivoValido = MotivoSchema.safeParse(motivo);
    if (!motivoValido.success) return { ok: false, error: motivoValido.error.issues[0]?.message ?? 'Motivo inválido' };
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const actual = await ingresoBloqueado(client, id);
        if (!actual || actual.anulado_at) {
            await client.query('ROLLBACK');
            return { ok: false, error: 'El ingreso no existe o ya estaba anulado' };
        }
        if (centavos(actual.cobrado) > 0) {
            await client.query('ROLLBACK');
            return { ok: false, error: 'Tiene cobros registrados. Anulá primero esos cobros para revertir el dinero de las cuentas.' };
        }
        await client.query(
            `UPDATE ingresos_extraordinarios SET anulado_at = now(), anulado_motivo = $2, updated_at = now() WHERE id = $1`,
            [id, motivoValido.data]
        );
        await client.query('COMMIT');
        revalidar();
        return { ok: true };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Error al anular el ingreso extraordinario:', error);
        return { ok: false, error: 'Ocurrió un error al anular el ingreso extraordinario' };
    } finally {
        client.release();
    }
}

export async function restaurarIngresoExtraordinario(id: string): Promise<Resultado> {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const actual = await ingresoBloqueado(client, id);
        if (!actual || !actual.anulado_at) {
            await client.query('ROLLBACK');
            return { ok: false, error: 'El ingreso no existe o no está anulado' };
        }
        await client.query(`UPDATE ingresos_extraordinarios SET anulado_at = NULL, anulado_motivo = NULL, updated_at = now() WHERE id = $1`, [id]);
        await client.query('COMMIT');
        revalidar();
        return { ok: true };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Error al restaurar el ingreso extraordinario:', error);
        return { ok: false, error: 'Ocurrió un error al restaurar el ingreso extraordinario' };
    } finally {
        client.release();
    }
}

// ─── Cobros (el dinero que realmente se recibió) ────────────────────────────

function validarCuenta(moneda: string, cuenta: string): string | null {
    return moneda === 'USD' && esCuentaSoloPesos(cuenta) ? EFECTIVO_SOLO_PESOS : null;
}

export async function registrarCobroExtraordinario(data: CobroExtraordinarioInput): Promise<Resultado> {
    const resultado = CobroExtraordinarioSchema.safeParse(data);
    if (!resultado.success) return { ok: false, error: resultado.error.issues[0]?.message ?? 'Datos inválidos' };
    const d = resultado.data;
    if (d.fecha > hoyEnArgentina()) return { ok: false, error: 'La fecha del cobro no puede ser futura: registrá el cobro cuando recibas el dinero.' };

    // Un ingreso en dólares cobrado en pesos usa el blue venta del día del cobro (igual que los
    // servicios). Se resuelve antes de abrir la transacción: puede consultar la API.
    let tipoCambioBlue: number | null = null;
    if (d.monedaPago === 'ARS') {
        const cotizacion = await resolverCotizacionBlue(d.fecha);
        if (!cotizacion.ok) return cotizacion;
        tipoCambioBlue = cotizacion.venta;
    }

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const ingreso = await ingresoBloqueado(client, d.ingresoId);
        if (!ingreso || ingreso.anulado_at) {
            await client.query('ROLLBACK');
            return { ok: false, error: 'El ingreso no existe o está anulado' };
        }
        const monedaPago = d.monedaPago ?? ingreso.moneda;
        const enOtraMoneda = monedaPago !== ingreso.moneda;
        if (enOtraMoneda && !(ingreso.moneda === 'USD' && monedaPago === 'ARS')) {
            await client.query('ROLLBACK');
            return { ok: false, error: 'Sólo un ingreso pactado en dólares se puede cobrar en pesos.' };
        }
        const errorCuenta = validarCuenta(monedaPago, d.cuentaDestino);
        if (errorCuenta) {
            await client.query('ROLLBACK');
            return { ok: false, error: errorCuenta };
        }
        const restante = (centavos(ingreso.monto_total) - centavos(ingreso.cobrado)) / 100;
        // Lo que se acredita al ingreso, en su moneda.
        let acreditado = d.monto;
        if (enOtraMoneda) {
            const equivalente = equivalenteEnMonedaDelIngreso(d.monto, tipoCambioBlue!, restante);
            if (equivalente === null) {
                await client.query('ROLLBACK');
                return { ok: false, error: 'El importe es demasiado chico para acreditar al ingreso' };
            }
            acreditado = equivalente;
        }
        const importe = validarImporteDeCobro(acreditado, restante);
        if (!importe.ok) {
            await client.query('ROLLBACK');
            return importe;
        }
        // El mismo cobro dos veces seguidas es casi seguro un doble envío.
        const duplicado = await client.query(
            `SELECT 1 FROM ingresos_extraordinarios_cobros
             WHERE ingreso_id = $1 AND fecha = $2 AND COALESCE(monto_recibido, monto) = $3 AND cuenta_destino = $4
               AND created_at > now() - $5::interval LIMIT 1`,
            [d.ingresoId, d.fecha, d.monto, d.cuentaDestino, VENTANA_DUPLICADO]
        );
        if (duplicado.rowCount) {
            await client.query('ROLLBACK');
            return { ok: false, error: 'Ese mismo cobro ya se registró hace instantes. Revisá el historial antes de cargarlo de nuevo.' };
        }
        const { rows } = await client.query(
            `INSERT INTO ingresos_extraordinarios_cobros
               (ingreso_id, fecha, monto, moneda, tipo_cambio, monto_recibido, moneda_recibida, cuenta_destino, notas)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
            [d.ingresoId, d.fecha, acreditado, ingreso.moneda, enOtraMoneda ? tipoCambioBlue : null,
             enOtraMoneda ? d.monto : null, enOtraMoneda ? monedaPago : null, d.cuentaDestino, d.notas ?? null]
        );
        await client.query('COMMIT');
        revalidar();
        return { ok: true, id: rows[0].id };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Error al registrar el cobro extraordinario:', error);
        return { ok: false, error: 'Ocurrió un error al registrar el cobro' };
    } finally {
        client.release();
    }
}

export async function editarCobroExtraordinario(cobroId: string, version: string, data: CobroExtraordinarioInput): Promise<Resultado> {
    const resultado = CobroExtraordinarioSchema.safeParse(data);
    if (!resultado.success) return { ok: false, error: resultado.error.issues[0]?.message ?? 'Datos inválidos' };
    const d = resultado.data;
    if (d.fecha > hoyEnArgentina()) return { ok: false, error: 'La fecha del cobro no puede ser futura.' };

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { rows: [cobro] } = await client.query(
            `SELECT ingreso_id, monto, monto_recibido, updated_at::text AS version FROM ingresos_extraordinarios_cobros WHERE id = $1 FOR UPDATE`, [cobroId]
        );
        if (!cobro) {
            await client.query('ROLLBACK');
            return { ok: false, error: 'El cobro no existe o fue anulado' };
        }
        if (cobro.monto_recibido !== null) {
            await client.query('ROLLBACK');
            return { ok: false, error: 'Este cobro se recibió en otra moneda que la del ingreso (con su cotización): no se edita. Anulalo y registralo de nuevo.' };
        }
        if (cobro.version !== version) {
            await client.query('ROLLBACK');
            return { ok: false, error: 'El cobro cambió mientras lo editabas. Volvé a abrirlo.' };
        }
        const ingreso = await ingresoBloqueado(client, cobro.ingreso_id);
        if (!ingreso || ingreso.anulado_at) {
            await client.query('ROLLBACK');
            return { ok: false, error: 'El ingreso no existe o está anulado' };
        }
        const errorCuenta = validarCuenta(ingreso.moneda, d.cuentaDestino);
        if (errorCuenta) {
            await client.query('ROLLBACK');
            return { ok: false, error: errorCuenta };
        }
        // Lo que falta cobrar, devolviendo antes el importe que este cobro ya tenía.
        const restante = (centavos(ingreso.monto_total) - centavos(ingreso.cobrado) + centavos(cobro.monto)) / 100;
        const importe = validarImporteDeCobro(d.monto, restante);
        if (!importe.ok) {
            await client.query('ROLLBACK');
            return importe;
        }
        const historial = await client.query(
            `INSERT INTO historial_ediciones (tabla, registro_id, datos_anteriores, datos_nuevos)
             SELECT 'ingresos_extraordinarios_cobros', c.id, to_jsonb(c), '{}'::jsonb
             FROM ingresos_extraordinarios_cobros c WHERE c.id = $1 RETURNING id`,
            [cobroId]
        );
        await client.query(
            `UPDATE ingresos_extraordinarios_cobros
             SET fecha = $2, monto = $3, cuenta_destino = $4, notas = $5, updated_at = now() WHERE id = $1`,
            [cobroId, d.fecha, d.monto, d.cuentaDestino, d.notas ?? null]
        );
        await client.query(
            `UPDATE historial_ediciones SET datos_nuevos = (SELECT to_jsonb(c) FROM ingresos_extraordinarios_cobros c WHERE c.id = $1) WHERE id = $2`,
            [cobroId, historial.rows[0].id]
        );
        await client.query('COMMIT');
        revalidar();
        return { ok: true };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Error al editar el cobro extraordinario:', error);
        return { ok: false, error: 'Ocurrió un error al guardar el cobro' };
    } finally {
        client.release();
    }
}

/**
 * Anular un cobro lo saca de su tabla y lo guarda entero en registros_anulados,
 * así deja de contar a la vez en la cuenta, el saldo del ingreso, Balance
 * Mensual y Gestión sin tocar ninguna consulta (mismo mecanismo que los pagos).
 */
export async function anularCobroExtraordinario(cobroId: string, motivo: string): Promise<Resultado> {
    const motivoValido = MotivoSchema.safeParse(motivo);
    if (!motivoValido.success) return { ok: false, error: motivoValido.error.issues[0]?.message ?? 'Motivo inválido' };
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { rows } = await client.query(`SELECT ingreso_id FROM ingresos_extraordinarios_cobros WHERE id = $1 FOR UPDATE`, [cobroId]);
        if (!rows[0]) {
            await client.query('ROLLBACK');
            return { ok: false, error: 'Ese cobro ya fue anulado o no existe' };
        }
        await client.query(`SELECT 1 FROM ingresos_extraordinarios WHERE id = $1 FOR UPDATE`, [rows[0].ingreso_id]);
        await client.query(
            `INSERT INTO registros_anulados (tabla, registro_id, datos, motivo)
             SELECT 'ingresos_extraordinarios_cobros', c.id, to_jsonb(c), $2 FROM ingresos_extraordinarios_cobros c WHERE c.id = $1`,
            [cobroId, motivoValido.data]
        );
        const borrado = await client.query(`DELETE FROM ingresos_extraordinarios_cobros WHERE id = $1`, [cobroId]);
        if (borrado.rowCount !== 1) throw new Error('No se pudo sacar el cobro');
        await client.query('COMMIT');
        revalidar();
        return { ok: true };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        if ((error as { code?: string }).code === CODIGO_DUPLICADO) return { ok: false, error: 'Ese cobro ya fue anulado' };
        console.error('Error al anular el cobro extraordinario:', error);
        return { ok: false, error: 'Ocurrió un error al anular el cobro' };
    } finally {
        client.release();
    }
}

export async function restaurarCobroExtraordinario(registroAnuladoId: string): Promise<Resultado> {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { rows: [archivado] } = await client.query(
            `SELECT registro_id, restaurado_at, datos->>'ingreso_id' AS ingreso_id, (datos->>'monto')::numeric AS monto, datos->>'cuenta_destino' AS cuenta_destino
             FROM registros_anulados WHERE id = $1 AND tabla = 'ingresos_extraordinarios_cobros' FOR UPDATE`,
            [registroAnuladoId]
        );
        if (!archivado) {
            await client.query('ROLLBACK');
            return { ok: false, error: 'No se encontró el cobro anulado' };
        }
        if (archivado.restaurado_at) {
            await client.query('ROLLBACK');
            return { ok: false, error: 'Ese cobro ya está restaurado' };
        }
        const ingreso = await ingresoBloqueado(client, archivado.ingreso_id);
        if (!ingreso) {
            await client.query('ROLLBACK');
            return { ok: false, error: 'El ingreso de ese cobro ya no existe' };
        }
        if (ingreso.anulado_at) {
            await client.query('ROLLBACK');
            return { ok: false, error: 'El ingreso de ese cobro está anulado: restauralo primero.' };
        }
        const restante = (centavos(ingreso.monto_total) - centavos(ingreso.cobrado)) / 100;
        if (centavos(archivado.monto) > centavos(restante)) {
            await client.query('ROLLBACK');
            return { ok: false, error: 'Ya se cobró el resto de ese ingreso: restaurar este cobro lo contaría dos veces.' };
        }
        const { rows: [ya] } = await client.query(`SELECT 1 AS existe FROM ingresos_extraordinarios_cobros WHERE id = $1`, [archivado.registro_id]);
        if (ya) {
            await client.query('ROLLBACK');
            return { ok: false, error: 'Ese cobro ya está activo' };
        }
        // Vuelve idéntico (mismo id, fecha, importe y cuenta); sólo updated_at marca la restauración.
        await client.query(
            `INSERT INTO ingresos_extraordinarios_cobros
             SELECT * FROM jsonb_populate_record(
                 NULL::ingresos_extraordinarios_cobros,
                 (SELECT datos || jsonb_build_object('updated_at', now()) FROM registros_anulados WHERE id = $1)
             )`,
            [registroAnuladoId]
        );
        await client.query(`UPDATE registros_anulados SET restaurado_at = now() WHERE id = $1`, [registroAnuladoId]);
        await client.query('COMMIT');
        revalidar();
        return { ok: true };
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Error al restaurar el cobro extraordinario:', error);
        return { ok: false, error: 'Ocurrió un error al restaurar el cobro' };
    } finally {
        client.release();
    }
}
