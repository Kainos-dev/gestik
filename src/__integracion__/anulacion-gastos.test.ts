import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it, vi } from 'vitest';

const url = process.env.GESTIK_DB_GASTOS_PRUEBAS;
if (url) {
    const destino = new URL(url);
    if (destino.hostname !== 'localhost' || destino.pathname !== '/gestik_gastos_test') {
        throw new Error('Usá una base local aislada llamada gestik_gastos_test.');
    }
}

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

describe.skipIf(!url)('Ciclo de gastos en PostgreSQL local', async () => {
    process.env.DATABASE_URL = url;
    const { pool } = await import('@/lib/db');
    const { crearGasto, editarGasto, anularGasto, restaurarGasto } = await import('@/features/gastos/actions');
    const { getGastos, getGastosAnulados, getGastosPorMes, getTotalGastosMes } = await import('@/features/gastos/queries');
    const { getDisponibleEnCuenta, getCajaDeAhorro } = await import('@/features/balance-mensual/queries');
    const { getUltimosMovimientos } = await import('@/features/dashboard/queries');
    afterAll(() => pool.end());

    const fecha = new Date();
    const mes = fecha.toISOString().slice(0, 7);
    const saldos = async () => [(await getDisponibleEnCuenta())?.total, (await getCajaDeAhorro())?.total];

    it('registra, edita, anula y restaura una sola vez en la cuenta y en los totales', async () => {
        const inicial = await saldos();
        const totalMes = async () => (await getGastosPorMes()).find((g) => g.mes === mes && g.moneda === 'ARS')!.total;
        const totalInicial = await totalMes();
        const gasto = {
            categoria: 'OTRO', descripcion: randomUUID(), monto: 50000, moneda: 'ARS', fecha,
            origenFondos: 'CUENTA', notas: 'Comprobante de prueba',
        } as const;
        await crearGasto(gasto);
        const id = (await getGastos()).find((g) => g.descripcion === gasto.descripcion)!.id;
        expect(await saldos()).toEqual([inicial[0]! - 50000, inicial[1]]);
        expect(await editarGasto(id, { ...gasto, monto: 60000 })).toEqual({ ok: true });
        expect(await saldos()).toEqual([inicial[0]! - 60000, inicial[1]]);
        expect(await totalMes()).toBe(totalInicial + 60000);

        expect((await anularGasto(id, '  ')).ok).toBe(false);
        const anulaciones = await Promise.all([anularGasto(id, ' Carga duplicada '), anularGasto(id, ' Carga duplicada ')]);
        expect(anulaciones.filter((r) => r.ok)).toHaveLength(1);
        expect(await saldos()).toEqual(inicial);
        expect(await totalMes()).toBe(totalInicial);
        expect((await getGastos()).some((g) => g.id === id)).toBe(false);
        expect((await getUltimosMovimientos()).some((g) => g.id === id)).toBe(false);
        expect((await editarGasto(id, gasto)).ok).toBe(false);

        const archivados = (await getGastosAnulados()).filter((g) => g.id === id);
        expect(archivados).toHaveLength(1);
        const [archivado] = archivados;
        expect(archivado).toMatchObject({ ...gasto, monto: 60000, motivo: 'Carga duplicada' });

        const restauraciones = await Promise.all([
            restaurarGasto(archivado.registroAnuladoId), restaurarGasto(archivado.registroAnuladoId),
        ]);
        expect(restauraciones.filter((r) => r.ok)).toHaveLength(1);
        expect(await saldos()).toEqual([inicial[0]! - 60000, inicial[1]]);
        expect(await totalMes()).toBe(totalInicial + 60000);
        expect((await getGastosAnulados()).some((g) => g.id === id)).toBe(false);
        expect((await getGastos()).find((g) => g.id === id)).toMatchObject({ ...gasto, monto: 60000 });

        expect((await editarGasto(id, { ...gasto, monto: 20000, origenFondos: 'CAJA_AHORRO' })).ok).toBe(true);
        expect(await saldos()).toEqual([inicial[0], inicial[1]! - 20000]);
        expect((await anularGasto(id, 'Motivo de prueba')).ok).toBe(true);
        expect(await saldos()).toEqual(inicial);
        const segundo = (await getGastosAnulados()).find((g) => g.id === id)!;
        expect(segundo.registroAnuladoId).not.toBe(archivado.registroAnuladoId);
        expect((await restaurarGasto(segundo.registroAnuladoId)).ok).toBe(true);
        expect(await saldos()).toEqual([inicial[0], inicial[1]! - 20000]);
    });

    it('conserva un gasto histórico sin origen sin afectar ningún saldo', async () => {
        const inicial = await saldos();
        const { rows: [{ id }] } = await pool.query(
            "INSERT INTO gastos (categoria, descripcion, monto, moneda, fecha) VALUES ('OTRO', $1, 80, 'ARS', $2) RETURNING id",
            [randomUUID(), fecha]
        );
        expect((await anularGasto(id, 'Prueba sin origen')).ok).toBe(true);
        expect(await saldos()).toEqual(inicial);
        const archivado = (await getGastosAnulados()).find((g) => g.id === id)!;
        expect(archivado.origenFondos).toBeNull();
        expect((await restaurarGasto(archivado.registroAnuladoId)).ok).toBe(true);
        expect(await saldos()).toEqual(inicial);
    });

    it('conserva el vínculo fijo y la conversión histórica en USD, y bloquea una restauración insegura', async () => {
        const inicial = await saldos();
        const totalUsd = async () => (await getTotalGastosMes()).find((g) => g.moneda === 'USD')!.total;
        const totalInicial = await totalUsd();
        const { rows: [fijo] } = await pool.query(
            `INSERT INTO gastos_fijos (nombre, categoria, monto, moneda, frecuencia, fecha_inicio, proximo_vencimiento)
             VALUES ($1, 'SOFTWARE', 10, 'USD', 'MENSUAL', $2, $2::timestamptz + INTERVAL '1 month')
             RETURNING id, proximo_vencimiento`,
            [randomUUID(), fecha]
        );
        const gasto = {
            gastoFijoId: fijo.id, categoria: 'SOFTWARE', descripcion: randomUUID(),
            monto: 10, moneda: 'USD', fecha, origenFondos: 'CUENTA',
        } as const;
        await crearGasto(gasto);
        const original = (await getGastos()).find((g) => g.descripcion === gasto.descripcion)!;
        expect(await saldos()).toEqual([inicial[0]! - 12000, inicial[1]]);
        expect(await totalUsd()).toBe(totalInicial + 10);
        expect((await anularGasto(original.id, 'Prueba gasto fijo')).ok).toBe(true);
        expect(await saldos()).toEqual(inicial);
        expect(await totalUsd()).toBe(totalInicial);

        const archivado = (await getGastosAnulados()).find((g) => g.id === original.id)!;
        expect(archivado).toMatchObject(gasto);
        await crearGasto(gasto);
        expect((await restaurarGasto(archivado.registroAnuladoId)).ok).toBe(false);
        const reemplazo = (await getGastos()).find((g) => g.descripcion === gasto.descripcion)!;
        expect((await anularGasto(reemplazo.id, 'Limpiar reemplazo de prueba')).ok).toBe(true);
        expect((await restaurarGasto(archivado.registroAnuladoId)).ok).toBe(true);
        expect(await saldos()).toEqual([inicial[0]! - 12000, inicial[1]]);
        expect(await totalUsd()).toBe(totalInicial + 10);
        const { rows: [actual] } = await pool.query('SELECT proximo_vencimiento FROM gastos_fijos WHERE id = $1', [fijo.id]);
        expect(actual.proximo_vencimiento).toEqual(fijo.proximo_vencimiento);

        await anularGasto(original.id, 'Prueba de vínculo eliminado');
        const ultimo = (await getGastosAnulados()).find((g) => g.id === original.id)!;
        await pool.query('DELETE FROM gastos_fijos WHERE id = $1', [fijo.id]);
        expect(await restaurarGasto(ultimo.registroAnuladoId)).toMatchObject({ ok: false, error: 'El gasto fijo original ya no existe.' });
        expect((await getGastosAnulados()).find((g) => g.id === original.id)?.gastoFijoId).toBe(fijo.id);
        expect(await saldos()).toEqual(inicial);
    });
});
