import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

// Sólo contra la base local aislada, con datos inventados que se borran al final.
const url = process.env.GESTIK_DB_GASTOS_PRUEBAS;
if (url) {
    const destino = new URL(url);
    if (destino.hostname !== 'localhost' || destino.pathname !== '/gestik_gastos_test') {
        throw new Error('Usá una base local aislada llamada gestik_gastos_test.');
    }
}

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

describe.skipIf(!url)('Finalización de gastos fijos en PostgreSQL local', async () => {
    process.env.DATABASE_URL = url;
    const { pool } = await import('@/lib/db');
    const { crearGastoFijo, editarGastoFijo, registrarGastoDelMes, renovarGastosFijosVencidos } =
        await import('@/features/gastos/actions');
    const { getGastosFijos, getGastoFijoById } = await import('@/features/gastos/queries');
    const { hoyEnArgentina } = await import('@/features/services/calendario');
    const { dateToSqlDateString } = await import('@/lib/utils');

    const creados: string[] = [];
    afterEach(async () => {
        await pool.query('DELETE FROM gastos WHERE gasto_fijo_id = ANY($1)', [creados]);
        await pool.query('DELETE FROM gastos_fijos WHERE id = ANY($1)', [creados]);
        creados.length = 0;
    });
    afterAll(() => pool.end());

    const dia = (fecha: string) => new Date(`${fecha}T00:00:00Z`);
    const datos = (inicio: string, fechaFin: string | null, frecuencia: 'MENSUAL' | 'ANUAL' = 'MENSUAL') => ({
        nombre: `Prueba ${randomUUID()}`, categoria: 'OFICINA' as const, monto: '1000', moneda: 'ARS' as const,
        frecuencia, origenFondos: 'ARQ' as const, fechaInicio: dia(inicio), fechaFin,
    });
    async function crear(d: ReturnType<typeof datos>) {
        await crearGastoFijo(d);
        const { id } = (await getGastosFijos()).find((g) => g.nombre === d.nombre)!;
        creados.push(id);
        return id;
    }
    const gastosDe = async (id: string) =>
        (await pool.query(
            `SELECT id, to_char(fecha AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS fecha, monto, origen_fondos, updated_at
             FROM gastos WHERE gasto_fijo_id = $1 ORDER BY gastos.fecha`,
            [id]
        )).rows;
    const fechasDe = async (id: string) => (await gastosDe(id)).map((g) => g.fecha);

    it('genera hasta la finalización (inclusive), a fin de mes, y nunca después ni dos veces', async () => {
        const id = await crear(datos('2025-01-31', '2025-04-30'));
        await Promise.all([renovarGastosFijosVencidos(), renovarGastosFijosVencidos()]);
        await renovarGastosFijosVencidos();
        expect(await fechasDe(id)).toEqual(['2025-02-28', '2025-03-31', '2025-04-30']);

        const fijo = (await getGastoFijoById(id))!;
        expect(fijo).toMatchObject({ fechaFin: '2025-04-30', estado: 'ACTIVO' });
        expect((await registrarGastoDelMes(id, fijo.proximoVencimiento)).ok).toBe(false);
        expect(await fechasDe(id)).toHaveLength(3);
    });

    it('deja afuera el pago del día siguiente a la finalización', async () => {
        const id = await crear(datos('2025-01-31', '2025-04-29'));
        await renovarGastosFijosVencidos();
        expect(await fechasDe(id)).toEqual(['2025-02-28', '2025-03-31']);
    });

    it('anual desde un 29/02', async () => {
        const id = await crear(datos('2024-02-29', '2025-02-28', 'ANUAL'));
        await renovarGastosFijosVencidos();
        expect(await fechasDe(id)).toEqual(['2025-02-28']);
    });

    it('al reabrirlo no genera los pagos de los meses en que no estuvo vigente', async () => {
        const d = datos('2025-01-10', '2025-03-31');
        const id = await crear(d);
        await renovarGastosFijosVencidos();
        const antes = await gastosDe(id);
        expect(antes.map((g) => g.fecha)).toEqual(['2025-02-10', '2025-03-10']);

        expect(await editarGastoFijo(id, { ...d, fechaFin: null })).toEqual({ ok: true });
        const hoy = hoyEnArgentina();
        expect(dateToSqlDateString((await getGastoFijoById(id))!.proximoVencimiento!) >= hoy).toBe(true);
        await renovarGastosFijosVencidos();
        expect((await gastosDe(id)).filter((g) => g.fecha < hoy)).toEqual(antes);
    });

    it('no deja reabrirlo si le falta un pago de antes de terminar', async () => {
        const d = datos('2025-01-10', '2025-03-31');
        const id = await crear(d);
        const antes = await getGastoFijoById(id);
        expect(await editarGastoFijo(id, { ...d, fechaFin: null })).toMatchObject({
            ok: false, error: expect.stringContaining('10/2/2025'),
        });
        expect(await getGastoFijoById(id)).toEqual(antes);
    });

    it('avisa los gastos posteriores, no guarda sin confirmar y al confirmar los conserva iguales', async () => {
        const d = datos('2025-01-10', null);
        const id = await crear(d);
        for (let i = 0; i < 2; i++) {
            expect(await registrarGastoDelMes(id, (await getGastoFijoById(id))!.proximoVencimiento)).toEqual({ ok: true });
        }
        const antes = await gastosDe(id);
        const fijo = await getGastoFijoById(id);

        const aviso = await editarGastoFijo(id, { ...d, fechaFin: '2025-02-28' });
        expect(aviso).toMatchObject({ ok: false, gastosPosteriores: [{ fecha: '2025-03-10', monto: 1000, moneda: 'ARS' }] });
        expect(await getGastoFijoById(id)).toEqual(fijo);

        expect(await editarGastoFijo(id, { ...d, fechaFin: '2025-02-28' }, true)).toEqual({ ok: true });
        expect(await getGastoFijoById(id)).toMatchObject({
            fechaFin: '2025-02-28', proximoVencimiento: fijo!.proximoVencimiento, origenFondos: 'ARQ',
        });
        expect(await gastosDe(id)).toEqual(antes);
        await renovarGastosFijosVencidos();
        expect(await gastosDe(id)).toEqual(antes);
    });
});
