// Pagos en dólares desde ARQ, cuenta de destino de los ingresos y cobros
// programados. Sólo contra una base local aislada, con datos inventados que se
// borran al final:
//   GESTIK_DB_TANDA_PRUEBAS=postgresql://gestik:local@localhost:54329/gestik_tanda_test npm test
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const url = process.env.GESTIK_DB_TANDA_PRUEBAS;
if (url) {
    const destino = new URL(url);
    if (!['localhost', '127.0.0.1'].includes(destino.hostname) || destino.pathname !== '/gestik_tanda_test') {
        throw new Error('Usá una base local aislada llamada gestik_tanda_test.');
    }
}

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/features/avisos/refrescar', () => ({ refrescarAvisos: vi.fn() }));

describe.skipIf(!url)('ARQ, cuentas de destino y cobros programados en PostgreSQL', async () => {
    process.env.DATABASE_URL = url;
    const { pool } = await import('@/lib/db');
    const { crearGasto, editarGasto, anularGasto, restaurarGasto } = await import('@/features/gastos/actions');
    const { getGastos, getGastosAnulados } = await import('@/features/gastos/queries');
    const { registrarMovimientoCuenta } = await import('@/features/balance-mensual/actions');
    const { getSaldoArq, getDisponibleEnCuenta, getCajaDeAhorro, getMovimientosArq, getMovimientosAhorro } =
        await import('@/features/balance-mensual/queries');
    const { reponerDeuda, anularReposicion, restaurarReposicion } = await import('@/features/deudas/actions');
    const { crearPago, editarPago, anularPago, restaurarPago } = await import('@/features/pagos/actions');
    const { getPagosByCliente, getPagosAnulados } = await import('@/features/pagos/queries');
    const { crearServicio, editarServicio, renovarServiciosVencidos } = await import('@/features/services/actions');
    const { getServicios, getServicioById } = await import('@/features/services/queries');
    const { getCargos } = await import('@/features/cargos/queries');
    const { cobrosProgramados } = await import('@/features/avisos/motor');
    const { ServicioSchema } = await import('@/features/services/schema');

    const HOY = '2027-03-10';
    const dia = (f: string) => new Date(`${f}T00:00:00Z`);
    const clientes: string[] = [];
    const gastos: string[] = [];
    const movimientos: string[] = [];
    const integrantes: string[] = [];

    const cotizar = (venta: number) =>
        pool.query(
            `INSERT INTO cotizaciones_dolar_cripto (compra, venta, actualizada_at, obtenida_at)
             VALUES ($1, $1, $2, $2) ON CONFLICT (actualizada_at) DO UPDATE SET venta = $1, compra = $1`,
            [venta, `${HOY}T11:00:00Z`]
        );

    beforeEach(async () => {
        vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${HOY}T12:00:00Z`) });
        vi.stubGlobal('fetch', async () => { throw new Error('sin red en las pruebas'); });
        await cotizar(1000);
    });

    afterEach(async () => {
        const g = gastos.splice(0);
        await pool.query('DELETE FROM gastos WHERE descripcion = ANY($1)', [g]);
        await pool.query(`DELETE FROM registros_anulados WHERE datos->>'descripcion' = ANY($1)`, [g]);
        const m = movimientos.splice(0);
        await pool.query('DELETE FROM movimientos_cuenta WHERE id = ANY($1) OR descripcion = ANY($1)', [m]);
        const i = integrantes.splice(0);
        await pool.query('DELETE FROM deudas WHERE integrante_id = ANY($1)', [i]);
        await pool.query('DELETE FROM integrantes WHERE id = ANY($1)', [i]);
        const c = clientes.splice(0);
        await pool.query(`DELETE FROM registros_anulados WHERE datos->>'cliente_id' = ANY($1)`, [c]);
        await pool.query('DELETE FROM historial_ediciones WHERE datos_anteriores->>\'cliente_id\' = ANY($1)', [c]);
        await pool.query('DELETE FROM pagos WHERE cliente_id = ANY($1)', [c]);
        await pool.query('DELETE FROM cargos WHERE cliente_id = ANY($1)', [c]);
        await pool.query('DELETE FROM servicios WHERE cliente_id = ANY($1)', [c]);
        await pool.query('DELETE FROM clientes WHERE id = ANY($1)', [c]);
        await pool.query('DELETE FROM cotizaciones_dolar_cripto WHERE actualizada_at = $1', [`${HOY}T11:00:00Z`]);
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });
    afterAll(() => pool.end());

    const arq = async () => {
        const s = await getSaldoArq();
        return { ars: Math.round(s.ars * 100) / 100, usdc: Math.round(s.usdc * 1e6) / 1e6 };
    };
    const cuentas = async () => ({
        mp: (await getDisponibleEnCuenta())!.total,
        efectivo: (await getCajaDeAhorro())!.total,
        ...(await arq()),
    });
    const masCentavos = (n: number) => Math.round(n * 100) / 100;
    // Deja ARQ con exactamente "usdc" disponibles.
    async function dejarUsdc(usdc: number) {
        const actual = (await arq()).usdc;
        const diferencia = Math.round((usdc - actual) * 1e6) / 1e6;
        if (diferencia === 0) return;
        const id = randomUUID();
        movimientos.push(id);
        await pool.query(
            `INSERT INTO movimientos_cuenta (id, tipo, cuenta, fecha, monto, moneda)
             VALUES ($1, $2, 'ARQ', '2027-01-01', $3, 'USDC')`,
            [id, diferencia > 0 ? 'INGRESO' : 'RETIRO', Math.abs(diferencia)]
        );
    }
    const gastoEnDolares = (monto: number) => {
        const descripcion = `Prueba ${randomUUID()}`;
        gastos.push(descripcion);
        return { categoria: 'OTRO', descripcion, monto, moneda: 'USD', fecha: dia(HOY), origenFondos: 'ARQ' } as const;
    };
    const idDe = async (descripcion: string) => (await getGastos()).find((g) => g.descripcion === descripcion)!;

    it('un gasto en dólares sin USDC descuenta pesos a la cripto venta, y se anula y restaura igual', async () => {
        await dejarUsdc(0);
        const antes = await arq();
        const datos = gastoEnDolares(5);
        expect(await crearGasto(datos)).toEqual({ ok: true });
        expect(await arq()).toEqual({ ars: masCentavos(antes.ars - 5000), usdc: 0 });
        const gasto = await idDe(datos.descripcion);
        expect(gasto.conversionArq).toMatchObject({ usdc: 0, ars: 5000, cotizacion: 1000, programado: false });
        expect((await getMovimientosArq()).find((m) => m.id === gasto.id))
            .toMatchObject({ monto: -5000, conversionArq: { usd: 5, cotizacion: 1000, programado: false } });

        await cotizar(2000); // la cotización queda congelada
        await anularGasto(gasto.id, 'prueba');
        expect(await arq()).toEqual(antes);
        const anulado = (await getGastosAnulados()).find((g) => g.descripcion === datos.descripcion)!;
        expect(await restaurarGasto(anulado.registroAnuladoId)).toEqual({ ok: true });
        expect(await arq()).toEqual({ ars: masCentavos(antes.ars - 5000), usdc: 0 });
    });

    it('con USDC suficientes sólo baja USDC; si no alcanzan, el resto sale en pesos', async () => {
        await dejarUsdc(10);
        const antes = await arq();
        await crearGasto(gastoEnDolares(4));
        expect(await arq()).toEqual({ ars: antes.ars, usdc: 6 });
        const mixto = gastoEnDolares(8);
        await crearGasto(mixto);
        expect(await arq()).toEqual({ ars: masCentavos(antes.ars - 2000), usdc: 0 });
        expect((await idDe(mixto.descripcion)).conversionArq).toMatchObject({ usdc: 6, ars: 2000 });
    });

    it('editar recalcula con la cotización guardada y no convierte dos veces', async () => {
        await dejarUsdc(10);
        const antes = await arq();
        const datos = gastoEnDolares(4);
        await crearGasto(datos);
        const { id } = await idDe(datos.descripcion);
        // Sólo la descripción: no cambia ningún saldo.
        expect(await editarGasto(id, datos)).toEqual({ ok: true });
        expect(await arq()).toEqual({ ars: antes.ars, usdc: 6 });
        // Sube por encima de los USDC: se reparte contando sus propios USDC una sola vez.
        expect(await editarGasto(id, { ...datos, monto: 12 })).toEqual({ ok: true });
        expect(await arq()).toEqual({ ars: masCentavos(antes.ars - 2000), usdc: 0 });
        await cotizar(3000);
        expect(await editarGasto(id, { ...datos, monto: 13 })).toEqual({ ok: true });
        expect(await arq()).toEqual({ ars: masCentavos(antes.ars - 3000), usdc: 0 });
        // Deja de ser de ARQ: vuelve todo.
        expect(await editarGasto(id, { ...datos, monto: 13, origenFondos: 'CUENTA' })).toEqual({ ok: true });
        expect(await arq()).toEqual({ ars: antes.ars, usdc: 10 });
    });

    it('sin cotización reciente no registra ni descuenta nada', async () => {
        await dejarUsdc(0);
        vi.setSystemTime(new Date('2027-05-01T12:00:00Z'));
        const antes = await arq();
        const datos = { ...gastoEnDolares(5), fecha: dia('2027-05-01') };
        expect(await crearGasto(datos)).toMatchObject({ ok: false });
        const operacionId = randomUUID();
        movimientos.push(operacionId);
        expect(await registrarMovimientoCuenta(
            { tipo: 'RETIRO', cuenta: 'ARQ', moneda: 'USDC', monto: 5, fecha: dia('2027-05-01'), operacionId }
        )).toMatchObject({ ok: false });
        expect(await arq()).toEqual(antes);
        expect((await getGastos()).some((g) => g.descripcion === datos.descripcion)).toBe(false);
    });

    it('un retiro en USDC sin saldo sale de los pesos, una sola vez aunque se reenvíe', async () => {
        await dejarUsdc(0);
        const antes = await arq();
        const operacionId = randomUUID();
        movimientos.push(operacionId);
        const datos = { tipo: 'RETIRO', cuenta: 'ARQ', moneda: 'USDC', monto: 5, fecha: dia(HOY), operacionId } as const;
        expect(await Promise.all([registrarMovimientoCuenta(datos), registrarMovimientoCuenta(datos)]))
            .toEqual([{ ok: true }, { ok: true }]);
        expect(await arq()).toEqual({ ars: masCentavos(antes.ars - 5000), usdc: 0 });
        expect((await getMovimientosArq()).filter((m) => m.id === operacionId))
            .toMatchObject([{ monedaSaldo: 'ARS', monto: -5000, conversionArq: { usd: 5 } }]);
    });

    it('una reposición en dólares desde ARQ sigue la misma regla, también al anularla y restaurarla', async () => {
        await dejarUsdc(2);
        const antes = await arq();
        const { rows: [integrante] } = await pool.query(
            'INSERT INTO integrantes (nombre) VALUES ($1) RETURNING id', [`Prueba ${randomUUID()}`]
        );
        integrantes.push(integrante.id);
        const { rows: [deuda] } = await pool.query(
            `INSERT INTO deudas (integrante_id, descripcion, monto_total, moneda, fecha)
             VALUES ($1, 'Prueba', 10, 'USD', $2) RETURNING id`, [integrante.id, dia(HOY)]
        );
        expect(await reponerDeuda(deuda.id, { montoPagado: 5, monedaPago: 'USD', origenFondos: 'ARQ', fecha: dia(HOY) }))
            .toMatchObject({ ok: true });
        const despues = { ars: masCentavos(antes.ars - 3000), usdc: 0 };
        expect(await arq()).toEqual(despues);
        const { rows: [r] } = await pool.query('SELECT id FROM reposiciones_deuda WHERE deuda_id = $1', [deuda.id]);
        expect(await anularReposicion(deuda.id, r.id)).toEqual({ ok: true });
        expect(await arq()).toEqual(antes);
        expect(await restaurarReposicion(deuda.id, r.id)).toEqual({ ok: true });
        expect(await arq()).toEqual(despues);
    });

    async function cliente() {
        const id = randomUUID();
        clientes.push(id);
        await pool.query(`INSERT INTO clientes (id, nombre, color) VALUES ($1, $2, '#000000')`, [id, `Prueba ${id}`]);
        return id;
    }
    const ingreso = (clienteId: string, montoPagado: number, cambios: Record<string, unknown> = {}) => ({
        clienteId, fecha: dia(HOY), montoPagado, monedaPago: 'ARS' as const, metodoPago: 'TRANSFERENCIA' as const, ...cambios,
    });

    it('cada ingreso entra sólo en la cuenta elegida, y anular y restaurar la respetan', async () => {
        const clienteId = await cliente();
        const antes = await cuentas();
        expect((await crearPago(ingreso(clienteId, 1000))).ok).toBe(true); // sin elegir: Mercado Pago
        expect((await crearPago(ingreso(clienteId, 200, { cuentaDestino: 'CAJA_AHORRO' }))).ok).toBe(true);
        expect((await crearPago(ingreso(clienteId, 30, { cuentaDestino: 'ARQ' }))).ok).toBe(true);
        expect((await crearPago(ingreso(clienteId, 4, { cuentaDestino: 'ARQ', monedaPago: 'USD' }))).ok).toBe(true);
        const despues = {
            mp: masCentavos(antes.mp + 1000), efectivo: masCentavos(antes.efectivo + 200),
            ars: masCentavos(antes.ars + 30), usdc: Math.round((antes.usdc + 4) * 1e6) / 1e6,
        };
        expect(await cuentas()).toEqual(despues);

        const pagos = await getPagosByCliente(clienteId);
        const enEfectivo = pagos.find((p) => p.cuentaDestino === 'CAJA_AHORRO')!;
        expect((await getMovimientosAhorro()).some((m) => m.id === enEfectivo.id && m.monto === 200)).toBe(true);

        // Editar sin decir la cuenta la conserva.
        expect((await editarPago(enEfectivo.id, ingreso(clienteId, 250))).ok).toBe(true);
        expect(await cuentas()).toEqual({ ...despues, efectivo: masCentavos(antes.efectivo + 250) });

        expect(await anularPago(enEfectivo.id, 'prueba')).toEqual({ ok: true });
        expect((await cuentas()).efectivo).toBe(antes.efectivo);
        const anulado = (await getPagosAnulados()).find((a) => a.pago.id === enEfectivo.id)!;
        expect(anulado.pago.cuentaDestino).toBe('CAJA_AHORRO');
        expect(await restaurarPago(anulado.registroAnuladoId)).toEqual({ ok: true });
        expect(await cuentas()).toEqual({ ...despues, efectivo: masCentavos(antes.efectivo + 250) });
    });

    it('Efectivo no admite dólares y un anulado anterior a la cuenta de destino vuelve a Mercado Pago', async () => {
        const clienteId = await cliente();
        const antes = await cuentas();
        expect((await crearPago(ingreso(clienteId, 5, { cuentaDestino: 'CAJA_AHORRO', monedaPago: 'USD' }))).ok).toBe(false);
        expect(await cuentas()).toEqual(antes);

        await crearPago(ingreso(clienteId, 700));
        const [pago] = await getPagosByCliente(clienteId);
        await anularPago(pago.id, 'prueba');
        await pool.query(`UPDATE registros_anulados SET datos = datos - 'cuenta_destino' WHERE registro_id = $1`, [pago.id]);
        const anulado = (await getPagosAnulados()).find((a) => a.pago.id === pago.id)!;
        expect(anulado.pago.cuentaDestino).toBe('CUENTA');
        expect(await restaurarPago(anulado.registroAnuladoId)).toEqual({ ok: true });
        expect(await cuentas()).toEqual({ ...antes, mp: masCentavos(antes.mp + 700) });
    });

    const delCliente = async (clienteId: string, hoy = HOY) =>
        cobrosProgramados(await getCargos(), await getServicios(), hoy).filter((c) => c.clienteId === clienteId);
    const cargosDe = async (servicioId: string) =>
        (await pool.query(
            `SELECT to_char(periodo AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS periodo,
                    to_char(vencimiento AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS vencimiento
             FROM cargos WHERE servicio_id = $1 ORDER BY vencimiento`, [servicioId]
        )).rows;

    async function servicioNuevo(clienteId: string, cambios: Record<string, unknown> = {}) {
        await crearServicio(ServicioSchema.parse({
            clienteId, tipo: 'SEO', precio: 420, moneda: 'ARS', frecuencia: 'MENSUAL', fechaInicio: dia('2027-02-15'), ...cambios,
        }));
        return (await getServicios()).find((s) => s.clienteId === clienteId)!;
    }

    it('un servicio nuevo nunca se cobra al final, y editar no lo cambia', async () => {
        const clienteId = await cliente();
        const s = await servicioNuevo(clienteId, { venceFinDeMes: true });
        expect([s.venceFinDeMes, s.cobraAlFinalizar]).toEqual([false, false]);
        expect(await cargosDe(s.id)).toEqual([{ periodo: '2027-02-15', vencimiento: '2027-02-15' }]);
        const datos = ServicioSchema.parse({
            clienteId, tipo: 'SEO', precio: 420, moneda: 'ARS', frecuencia: 'MENSUAL', fechaInicio: dia('2027-02-15'), venceFinDeMes: true,
        });
        expect(await editarServicio(s.id, datos)).toEqual({ ok: true });
        expect((await getServicioById(s.id))!.venceFinDeMes).toBe(false);
    });

    it('el que cobra al finalizar aplica el adelanto al período que termina y no duplica el cargo', async () => {
        const clienteId = await cliente();
        const s = await servicioNuevo(clienteId);
        // Como los de la modalidad anterior: el período 15/2 se cobra el 15/3.
        await pool.query('UPDATE servicios SET cobra_al_finalizar = true, proximo_vencimiento = $2 WHERE id = $1', [s.id, dia('2027-03-15')]);
        await pool.query('UPDATE cargos SET vencimiento = $2 WHERE servicio_id = $1', [s.id, dia('2027-03-15')]);
        // Cubre ese cargo y adelanta 180 del período 15/3 → 15/4.
        expect((await crearPago(ingreso(clienteId, 600, { servicioId: s.id }))).ok).toBe(true);
        expect((await delCliente(clienteId))[0]).toMatchObject({
            vencimiento: '2027-04-15', inicioPeriodo: '2027-03-15', monto: 420, saldo: 240, programado: true,
        });
        expect(await cargosDe(s.id)).toHaveLength(1);

        vi.setSystemTime(new Date('2027-04-15T12:00:00Z'));
        await renovarServiciosVencidos();
        await renovarServiciosVencidos();
        expect(await cargosDe(s.id)).toEqual([
            { periodo: '2027-02-15', vencimiento: '2027-03-15' },
            { periodo: '2027-03-15', vencimiento: '2027-04-15' },
        ]);
        const cargo = (await getCargos()).find((c) => c.servicioId === s.id && c.montoCubierto === 180)!;
        expect(cargo.cobraAlFinalizar).toBe(true);
        expect((await delCliente(clienteId, '2027-04-15'))[0]).toMatchObject({ vencimiento: '2027-05-15', saldo: 420 });
    });

    it('con un cargo vencido muestra además el siguiente, y un adelanto no se duplica al llegar el cron', async () => {
        const clienteId = await cliente();
        const s = await servicioNuevo(clienteId);
        expect((await delCliente(clienteId)).map((c) => [c.vencimiento, c.saldo])).toEqual([['2027-03-15', 420]]);
        // Cubre el cargo de febrero, todo marzo y 100 de abril.
        expect((await crearPago(ingreso(clienteId, 940, { servicioId: s.id }))).ok).toBe(true);
        expect((await delCliente(clienteId)).map((c) => [c.vencimiento, c.saldo]))
            .toEqual([['2027-03-15', 0], ['2027-04-15', 320]]);
        vi.setSystemTime(new Date('2027-03-15T12:00:00Z'));
        await renovarServiciosVencidos();
        await renovarServiciosVencidos();
        expect(await cargosDe(s.id)).toHaveLength(2);
        expect((await getCargos()).filter((c) => c.servicioId === s.id).map((c) => c.montoCubierto).sort())
            .toEqual([420, 420]);
        expect((await delCliente(clienteId, '2027-03-15')).map((c) => [c.vencimiento, c.saldo])).toEqual([['2027-04-15', 320]]);
    });

    it('muestra el próximo cobro sin crear cargos, hasta la finalización', async () => {
        const clienteId = await cliente();
        const s = await servicioNuevo(clienteId, { fechaFin: '2027-04-30' });
        const antes = await cargosDe(s.id);
        expect((await delCliente(clienteId)).map((c) => c.vencimiento)).toEqual(['2027-03-15']);
        expect((await delCliente(clienteId, '2027-05-01')).map((c) => c.vencimiento)).toEqual(['2027-03-15', '2027-04-15']);
        expect(await cargosDe(s.id)).toEqual(antes);
    });
});
