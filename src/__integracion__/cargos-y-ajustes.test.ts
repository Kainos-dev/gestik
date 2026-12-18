import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const url = process.env.GESTIK_DB_TANDA_PRUEBAS;
if (url) {
    const destino = new URL(url);
    if (!['localhost', '127.0.0.1'].includes(destino.hostname) || destino.pathname !== '/gestik_tanda_test') {
        throw new Error('Usá una base local aislada llamada gestik_tanda_test.');
    }
}

const sesion = vi.hoisted(() => ({ token: undefined as string | undefined }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => ({ value: sesion.token }) }) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/features/avisos/refrescar', () => ({ refrescarAvisos: vi.fn() }));

describe.skipIf(!url)('Retiro de cargos y ajustes de saldo en PostgreSQL', async () => {
    process.env.DATABASE_URL = url;
    process.env.SESSION_SECRET = 'sesion-local-de-prueba';
    const { createSessionToken } = await import('@/lib/session');
    const { pool } = await import('@/lib/db');
    const { crearServicio, desactivarServicio, renovarServiciosVencidos } = await import('@/features/services/actions');
    const { crearPago, anularPago, restaurarPago } = await import('@/features/pagos/actions');
    const { getPagosByCliente, getPagosAnulados, getServiciosParaSelector } = await import('@/features/pagos/queries');
    const { getCargos } = await import('@/features/cargos/queries');
    const { getCargosFacturadoMes, getCargosProyectadosMes } = await import('@/features/dashboard/queries');
    const { avisosDeCobros } = await import('@/features/avisos/motor');
    const { getServicios } = await import('@/features/services/queries');
    const { ajustarSaldo } = await import('@/features/balance-mensual/ajustar-saldo');
    const { getDatosGestion } = await import('@/features/finanzas/gestion');
    const { getSaldoArq, getDisponibleEnCuenta, getCajaDeAhorro, getMovimientosArq } = await import('@/features/balance-mensual/queries');

    const desde = '2026-12-01';
    const diciembre = new Date('2026-12-01T00:00:00Z');
    const clientes: string[] = [];
    const operaciones: string[] = [];

    beforeEach(async () => {
        vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-10T12:00:00Z') });
        sesion.token = await createSessionToken();
    });

    afterEach(async () => {
        await pool.query('DELETE FROM ajustes_saldo WHERE id = ANY($1::uuid[])', [operaciones.splice(0)]);
        if (clientes.length) {
            const ids = clientes.splice(0);
            await pool.query("DELETE FROM historial_ediciones WHERE tabla = 'cargos' AND registro_id IN (SELECT id FROM cargos WHERE cliente_id = ANY($1::text[]))", [ids]);
            await pool.query("DELETE FROM registros_anulados WHERE tabla = 'pagos' AND datos->>'cliente_id' = ANY($1::text[])", [ids]);
            await pool.query('DELETE FROM pagos WHERE cliente_id = ANY($1::text[])', [ids]);
            await pool.query('DELETE FROM cargos WHERE cliente_id = ANY($1::text[])', [ids]);
            await pool.query('DELETE FROM servicios WHERE cliente_id = ANY($1::text[])', [ids]);
            await pool.query('DELETE FROM clientes WHERE id = ANY($1::text[])', [ids]);
        }
        vi.useRealTimers();
    });
    afterAll(() => pool.end());

    async function servicio() {
        const clienteId = randomUUID();
        clientes.push(clienteId);
        await pool.query('INSERT INTO clientes (id, nombre, color) VALUES ($1, $2, $3)', [clienteId, 'Cliente de prueba', '#ffffff']);
        await crearServicio({
            clienteId, tipo: 'MARKETING', precio: 300000, moneda: 'ARS',
            frecuencia: 'MENSUAL', fechaInicio: diciembre, fechaFin: null, venceFinDeMes: false,
        });
        const { rows: [cargo] } = await pool.query('SELECT id, servicio_id FROM cargos WHERE cliente_id = $1', [clienteId]);
        return { clienteId, id: cargo.servicio_id as string, cargoId: cargo.id as string };
    }

    async function revisar(id: string, fecha = desde) {
        const vista = await desactivarServicio(id, fecha);
        if (vista.ok || !vista.cargosPosteriores) throw new Error('Faltó la confirmación de cargos');
        return vista.cargosPosteriores.map(({ vencimiento, ...cargo }) => ({ ...cargo, fecha: vencimiento }));
    }

    it('conserva las obligaciones con confirmación', async () => {
        const { id, cargoId } = await servicio();
        expect(await revisar(id)).toMatchObject([{ id: cargoId, monto: 300000, moneda: 'ARS' }]);
        expect(await desactivarServicio(id, desde, true)).toEqual({ ok: true });
        expect((await getCargos()).some((c) => c.id === cargoId)).toBe(true);
        expect((await getServicios()).find((s) => s.id === id)?.estadoEfectivo).toBe('PAUSADO');
    });

    it.each([undefined, '', '   '])('retira sin motivo (%j): guarda una descripción automática y conserva el original', async (motivo) => {
        const { id, cargoId } = await servicio();
        expect(await desactivarServicio(id, desde, false, { motivo, cargos: await revisar(id) })).toEqual({ ok: true });
        const { rows: [archivo] } = await pool.query(
            `SELECT c.retirado_at, h.datos_anteriores AS original, h.datos_nuevos AS cambio
             FROM cargos c JOIN historial_ediciones h ON h.registro_id = c.id WHERE c.id = $1`, [cargoId]
        );
        expect(archivo.retirado_at).toBeTruthy();
        expect(archivo.original).toMatchObject({ id: cargoId, monto: 300000, retirado_at: null });
        expect(archivo.cambio).toMatchObject({
            quitado: true, motivo: 'Cargo retirado por desactivación del servicio', desactivado_desde: desde,
        });
        expect((await getCargos()).some((c) => c.id === cargoId)).toBe(false);
    });

    it('sin motivo tampoco retira un cargo con cobros aplicados', async () => {
        const { id, clienteId, cargoId } = await servicio();
        expect(await crearPago({
            clienteId, servicioId: id, fecha: diciembre, montoPagado: 1000,
            monedaPago: 'ARS', metodoPago: 'TRANSFERENCIA',
        })).toMatchObject({ ok: true });
        const cargos = await revisar(id);
        expect(await desactivarServicio(id, desde, false, { motivo: '', cargos }))
            .toMatchObject({ ok: false, cargosPosteriores: [{ id: cargoId, impedimentoRetiro: 'Tiene cobros aplicados' }] });
        expect((await getServicios()).find((s) => s.id === id)?.estadoEfectivo).toBe('ACTIVO');
        expect((await getCargos()).find((c) => c.id === cargoId)?.montoCubierto).toBe(1000);
    });

    it('retira un cargo vencido, conserva el original y lo excluye de Avisos, Balance y cron', async () => {
        const { id, cargoId, clienteId } = await servicio();
        const avisos = async () =>
            avisosDeCobros(await getCargos(), await getServicios(), '2026-12-10').pendientes.filter((a) => a.clave === `cobro:${clienteId}`);
        expect((await avisos()).length).toBeGreaterThan(0);
        const retiro = { motivo: 'No se prestó el servicio', cargos: await revisar(id) };
        expect(await desactivarServicio(id, desde, false, retiro)).toEqual({ ok: true });
        const { rows: [archivo] } = await pool.query(
            `SELECT c.retirado_at, h.datos_anteriores AS original, h.datos_nuevos AS cambio
             FROM cargos c JOIN historial_ediciones h ON h.registro_id = c.id WHERE c.id = $1`, [cargoId]
        );
        expect(archivo.retirado_at).toBeTruthy();
        expect(archivo.original).toMatchObject({ id: cargoId, monto: 300000, retirado_at: null });
        expect(archivo.cambio.motivo).toBe(retiro.motivo);
        expect((await getCargos()).some((c) => c.id === cargoId)).toBe(false);
        expect((await getCargosFacturadoMes(diciembre)).some((c) => c.id === cargoId)).toBe(false);
        expect(await avisos()).toHaveLength(0);
        vi.setSystemTime(new Date('2027-01-10T12:00:00Z'));
        expect(await renovarServiciosVencidos()).toMatchObject({ cargosCreados: 0, errores: [] });
        expect(await getCargosProyectadosMes(new Date('2027-01-01T00:00:00Z'))).toHaveLength(0);
    });

    it.each([100000, 300000])('bloquea un cobro de %s registrado después de la vista previa', async (montoPagado) => {
        const { clienteId, id, cargoId } = await servicio();
        const cargos = await revisar(id);
        expect(await crearPago({
            clienteId, servicioId: id, fecha: diciembre, montoPagado,
            monedaPago: 'ARS', metodoPago: 'TRANSFERENCIA',
        })).toMatchObject({ ok: true });
        expect(await desactivarServicio(id, desde, false, { motivo: 'Prueba de bloqueo', cargos }))
            .toMatchObject({ ok: false, cargosPosteriores: [{ id: cargoId, impedimentoRetiro: 'Tiene cobros aplicados' }] });
        expect((await getServicios()).find((s) => s.id === id)?.estadoEfectivo).toBe('ACTIVO');
        expect((await getCargos()).find((c) => c.id === cargoId)?.montoCubierto).toBe(montoPagado);
    });

    it('calcula el importe pendiente en la moneda del cargo tras anular y restaurar un cobro', async () => {
        const { clienteId, id } = await servicio();
        const pendiente = async () => (await getServiciosParaSelector(clienteId)).find((s) => s.id === id)?.saldo_pendiente;
        expect(await pendiente()).toBe(300000);
        expect(await crearPago({
            clienteId, servicioId: id, fecha: diciembre, montoPagado: 100000,
            monedaPago: 'ARS', metodoPago: 'TRANSFERENCIA',
        })).toMatchObject({ ok: true });
        expect(await pendiente()).toBe(200000);
        const [pago] = await getPagosByCliente(clienteId);
        expect(await anularPago(pago.id, 'Anulación de prueba')).toMatchObject({ ok: true });
        expect(await pendiente()).toBe(300000);
        const anulado = (await getPagosAnulados()).find((p) => p.pago.id === pago.id)!;
        expect(await restaurarPago(anulado.registroAnuladoId)).toMatchObject({ ok: true });
        expect(await pendiente()).toBe(200000);
    });

    it('protege un período iniciado antes de la fecha de desactivación', async () => {
        const { id, cargoId } = await servicio();
        // Como los cargos anteriores: el período empezó el 1 y vence más adelante.
        await pool.query(`UPDATE cargos SET vencimiento = '2026-12-31T00:00:00Z' WHERE id = $1`, [cargoId]);
        expect(await revisar(id, '2026-12-10')).toMatchObject([{ impedimentoRetiro: 'El período empezó antes de la desactivación' }]);
    });

    function operacion() {
        const id = randomUUID();
        operaciones.push(id);
        return id;
    }

    it('ajusta ARQ en cada moneda, exige reconfirmar y no duplica la solicitud', async () => {
        const anterior = await getSaldoArq();
        const datos = {
            cuenta: 'ARQ', moneda: 'ARS', operacionId: operacion(), saldoVisto: anterior.ars,
            saldoReal: String(anterior.ars + 163), motivo: 'Conciliación de prueba',
        } as const;
        expect(await Promise.all([ajustarSaldo(datos), ajustarSaldo(datos)]))
            .toEqual([{ ok: true, ajustado: true }, { ok: true, ajustado: true }]);
        expect(await getSaldoArq()).toEqual({ ...anterior, ars: anterior.ars + 163 });
        const negativo = { ...datos, operacionId: operacion(), saldoReal: String(anterior.ars) };
        expect(await ajustarSaldo(negativo)).toMatchObject({ ok: false, saldoActual: anterior.ars + 163 });
        expect(await ajustarSaldo({ ...negativo, saldoVisto: anterior.ars + 163 })).toEqual({ ok: true, ajustado: true });
        expect(await ajustarSaldo({
            ...datos, moneda: 'USDC', operacionId: operacion(), saldoVisto: anterior.usdc, saldoReal: '1,123456',
        })).toEqual({ ok: true, ajustado: true });
        expect(await getSaldoArq()).toEqual({ ars: anterior.ars, usdc: 1.123456 });
        expect(await getMovimientosArq()).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: datos.operacionId, monto: 163, tipo: 'AJUSTE_SALDO', nombre: datos.motivo }),
            expect.objectContaining({ id: negativo.operacionId, monto: -163, monedaSaldo: 'ARS' }),
            expect.objectContaining({ monto: 1.123456 - anterior.usdc, monedaSaldo: 'USDC' }),
        ]));
        expect(await ajustarSaldo({ ...datos, operacionId: operacion(), saldoReal: String(anterior.ars) }))
            .toEqual({ ok: true, ajustado: false });
    });

    it('aplica un ajuste en cada cuenta en pesos y exige sesión y motivo', async () => {
        const gestionAntes = await getDatosGestion();
        for (const [cuenta, leer] of [['CUENTA', getDisponibleEnCuenta], ['CAJA_AHORRO', getCajaDeAhorro]] as const) {
            const antes = (await leer())!.total;
            const datos = { cuenta, moneda: 'ARS', operacionId: operacion(), saldoVisto: antes, saldoReal: String(antes + 50), motivo: 'Saldo según extracto' } as const;
            for (const motivo of ['', ' ', 'ab']) {
                expect(await ajustarSaldo({ ...datos, motivo })).toMatchObject({ ok: false });
            }
            expect(await ajustarSaldo({ ...datos, moneda: 'USDC' })).toMatchObject({ ok: false });
            expect(await ajustarSaldo(datos)).toEqual({ ok: true, ajustado: true });
            expect((await leer())!.total).toBe(antes + 50);
        }
        expect(await getDatosGestion()).toEqual(gestionAntes);
        sesion.token = undefined;
        expect(await ajustarSaldo({ cuenta: 'ARQ', moneda: 'ARS', operacionId: operacion(), saldoVisto: 0, saldoReal: '100', motivo: 'Sin sesión' }))
            .toMatchObject({ ok: false, error: expect.stringContaining('sesión') });
    });
});

