'use server';

import { z } from 'zod';
import { cookies } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { pool } from '@/lib/db';
import { parsearImporte } from '@/lib/importe';
import { isValidSessionToken, SESSION_COOKIE } from '@/lib/session';
import { hoyEnArgentina } from '@/features/services/calendario';
import { refrescarAvisos } from '@/features/avisos/refrescar';
import { sqlMovimientos } from './queries';

const AjusteSchema = z.object({
    operacionId: z.uuid(),
    cuenta: z.enum(['CUENTA', 'CAJA_AHORRO', 'ARQ', 'AHORRO']),
    moneda: z.enum(['ARS', 'USDC']),
    saldoVisto: z.number(),
    saldoReal: z.string(),
    motivo: z.string().trim().min(3).max(500),
});

type ResultadoAjuste =
    | { ok: true; ajustado: boolean }
    | { ok: false; error: string; saldoActual?: number };

export async function ajustarSaldo(datos: z.input<typeof AjusteSchema>): Promise<ResultadoAjuste> {
    const token = (await cookies()).get(SESSION_COOKIE)?.value;
    if (!await isValidSessionToken(token)) return { ok: false, error: 'Iniciá sesión para ajustar el saldo.' };

    const parsed = AjusteSchema.safeParse(datos);
    if (!parsed.success) return { ok: false, error: 'Revisá el saldo y escribí un motivo de entre 3 y 500 caracteres.' };
    const { cuenta, moneda, motivo, operacionId, saldoVisto, saldoReal } = parsed.data;
    if (moneda === 'USDC' && cuenta !== 'ARQ') return { ok: false, error: 'La cuenta solo admite ajustes en ARS.' };
    const decimales = moneda === 'USDC' ? 6 : 2;
    const objetivo = parsearImporte(saldoReal, { decimales });
    if (!objetivo.ok) return { ok: false, error: objetivo.error };

    const client = await pool.connect();
    let resultado: ResultadoAjuste;
    try {
        await client.query('BEGIN');
        await client.query("SET LOCAL lock_timeout = '5s'");
        await client.query('LOCK TABLE ajustes_saldo IN SHARE ROW EXCLUSIVE MODE');
        const { rows: [previo] } = await client.query(
            `SELECT cuenta = $2 AND moneda = $3 AND saldo_objetivo = $4
                    AND motivo = $5 AND saldo_anterior::float8 = $6 AS coincide
             FROM ajustes_saldo WHERE id = $1`,
            [operacionId, cuenta, moneda, objetivo.valor, motivo, saldoVisto]
        );
        if (previo) {
            resultado = previo.coincide
                ? { ok: true, ajustado: true }
                : { ok: false, error: 'Esta operación ya se usó. Volvé a abrir el formulario.' };
        } else {
            // Las escrituras que afectan el saldo esperan hasta que se confirme el ajuste.
            await client.query(`LOCK TABLE cotizaciones_dolar_blue, gastos, movimientos_cuenta,
                                pagos, ingresos_extraordinarios_cobros, reposiciones_deuda, transferencias_cuenta IN SHARE MODE`);
            const fecha = hoyEnArgentina();
            const { rows: [saldo] } = await client.query(
                `WITH ${sqlMovimientos(cuenta)}, total AS (
                    SELECT COALESCE(SUM(monto), 0) AS monto,
                           COALESCE(bool_or(monto IS NULL), false) AS incompleto
                    FROM movimientos
                    WHERE $1::text <> 'USDC' AND $4::text <> 'ARQ' OR moneda_original = $1
                 )
                 SELECT (SELECT desde <= $2::date FROM inicio) AS disponible,
                        monto::text AS exacto, monto::float8 AS actual, incompleto,
                        round(monto, $3::int) = $5::numeric AS coincide
                 FROM total`,
                [moneda, fecha, decimales, cuenta, objetivo.valor]
            );
            if (!saldo.disponible || saldo.incompleto) {
                resultado = { ok: false, error: 'El saldo requiere un saldo inicial vigente y todas sus cotizaciones históricas.' };
            } else if (saldo.actual !== saldoVisto) {
                resultado = { ok: false, error: 'Cambió el saldo. Revisá la diferencia antes de volver a confirmar.', saldoActual: saldo.actual };
            } else if (saldo.coincide) {
                resultado = { ok: true, ajustado: false };
            } else {
                await client.query(
                    `INSERT INTO ajustes_saldo (id, cuenta, moneda, fecha, saldo_anterior, saldo_objetivo, motivo)
                     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
                    [operacionId, cuenta, moneda, fecha, saldo.exacto, objetivo.valor, motivo]
                );
                resultado = { ok: true, ajustado: true };
            }
        }
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Error al ajustar el saldo:', error);
        return { ok: false, error: 'No se pudo guardar el ajuste. Probá de nuevo.' };
    } finally {
        client.release();
    }

    if (resultado.ok && resultado.ajustado) {
        revalidatePath('/dashboard');
        refrescarAvisos();
    }
    return resultado;
}
