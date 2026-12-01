import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Sólo contra una base local aislada: un clon descartable de la de desarrollo.
// Los crons recorren todo, así que también generan cargos y gastos del clon.
const url = process.env.GESTIK_DB_VIGENCIA_PRUEBAS;
if (url) {
    const destino = new URL(url);
    if (destino.hostname !== 'localhost' || destino.pathname !== '/gestik_vigencia_test') {
        throw new Error('Usá una base local aislada llamada gestik_vigencia_test.');
    }
}

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

describe.skipIf(!url)('Desactivaciones y cuotas en PostgreSQL local', async () => {
    process.env.DATABASE_URL = url;
    const { pool } = await import('@/lib/db');
    const servicios = await import('@/features/services/actions');
    const { getServicioById } = await import('@/features/services/queries');
    const gastos = await import('@/features/gastos/actions');
    const { getGastosFijos, getGastoFijoById, getGastosAnulados, getTotalGastosMes } =
        await import('@/features/gastos/queries');
    const { calcularGastosFijosDelMes } = await import('@/features/gastos/services');
    const { getCargosFacturadoMes, getCargosProyectadosMes } = await import('@/features/dashboard/queries');
    const { getDisponibleEnCuenta, getSaldoArq } = await import('@/features/balance-mensual/queries');
    const { registrarMovimientoCuenta } = await import('@/features/balance-mensual/actions');
    const { getCargos } = await import('@/features/cargos/queries');
    const { quitarCargo } = await import('@/features/cargos/actions');
    const { calcularEstadoCargo } = await import('@/features/cargos/services');
    const { anularPago, crearPago, restaurarPago } = await import('@/features/pagos/actions');
    const { PLAN_NO_SE_DESACTIVA } = await import('@/features/gastos/cuotas');
    const { crearDeuda, reponerDeuda } = await import('@/features/deudas/actions');

    const dia = (fecha: string) => new Date(`${fecha}T00:00:00Z`);
    const el = (fecha: string) => vi.setSystemTime(new Date(`${fecha}T15:00:00Z`));
    const gastosFijos: string[] = [];
    const clientes: string[] = [];

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
    });
    afterEach(async () => {
        vi.useRealTimers();
        await pool.query(`DELETE FROM registros_anulados WHERE datos->>'gasto_fijo_id' = ANY($1)`, [gastosFijos]);
        await pool.query('DELETE FROM gastos WHERE gasto_fijo_id = ANY($1)', [gastosFijos]);
        await pool.query('DELETE FROM gastos_fijos WHERE id = ANY($1)', [gastosFijos]);
        await pool.query('DELETE FROM historial_ediciones WHERE registro_id = ANY($1)', [gastosFijos]);
        await pool.query(`DELETE FROM registros_anulados WHERE datos->>'cliente_id' = ANY($1)`, [clientes]);
        await pool.query('DELETE FROM pagos WHERE cliente_id = ANY($1)', [clientes]);
        await pool.query('DELETE FROM cargos WHERE cliente_id = ANY($1)', [clientes]);
        await pool.query('DELETE FROM servicios WHERE cliente_id = ANY($1)', [clientes]);
        await pool.query('DELETE FROM clientes WHERE id = ANY($1)', [clientes]);
        gastosFijos.length = clientes.length = 0;
    });
    afterAll(() => pool.end());

    // ─── Servicios ──────────────────────────────────────────────────────────

    async function crearServicio(inicio: string, cambios: object = {}) {
        const { rows: [cliente] } = await pool.query(
            `INSERT INTO clientes (nombre, color) VALUES ($1, '#000000') RETURNING id`, [`Prueba ${randomUUID()}`]
        );
        clientes.push(cliente.id);
        const datos = {
            clienteId: cliente.id as string, tipo: 'SEO' as const, precio: 1000, moneda: 'ARS' as const,
            frecuencia: 'MENSUAL' as const, fechaInicio: dia(inicio), venceFinDeMes: false, fechaFin: null, ...cambios,
        };
        await servicios.crearServicio(datos);
        const { rows: [{ id }] } = await pool.query('SELECT id FROM servicios WHERE cliente_id = $1', [cliente.id]);
        return { id: id as string, datos };
    }
    const cargosDe = async (id: string) => (await getServicioById(id))!.vencimientosConCargo;
    const enBalance = async (id: string, mes: string) => {
        const { clienteNombre } = (await getServicioById(id))!;
        return [...(await getCargosFacturadoMes(dia(mes))), ...(await getCargosProyectadosMes(dia(mes)))]
            .filter((c) => c.clienteNombre === clienteNombre).length;
    };

    it('servicio de los días 1, desactivado del 15/1 al 28/2: no cobra febrero y vuelve el 1/3', async () => {
        el('2027-01-15');
        const { id } = await crearServicio('2027-01-01');
        const cargoOriginal = (await pool.query('SELECT * FROM cargos WHERE servicio_id = $1', [id])).rows;
        expect(await servicios.desactivarServicio(id, '2027-01-15')).toEqual({ ok: true });
        expect(await getServicioById(id)).toMatchObject({ estado: 'ACTIVO', estadoEfectivo: 'PAUSADO', proximoCobro: null });
        expect([await enBalance(id, '2027-01-01'), await enBalance(id, '2027-02-01'), await enBalance(id, '2027-03-01')])
            .toEqual([1, 0, 0]);

        el('2027-02-10');
        await servicios.renovarServiciosVencidos();
        expect(await cargosDe(id)).toEqual(['2027-01-01']);
        expect((await servicios.desactivarServicio(id, '2027-02-10')).ok).toBe(false);
        // Reactivación programada: sigue desactivado hasta ese día y ya se proyecta marzo.
        expect(await servicios.reactivarServicio(id, '2027-03-01')).toEqual({ ok: true });
        expect((await getServicioById(id))!.estadoEfectivo).toBe('PAUSADO');
        expect([await enBalance(id, '2027-02-01'), await enBalance(id, '2027-03-01')]).toEqual([0, 1]);

        el('2027-03-01');
        expect((await getServicioById(id))!.estadoEfectivo).toBe('ACTIVO');
        await Promise.all([servicios.renovarServiciosVencidos(), servicios.renovarServiciosVencidos()]);
        expect(await cargosDe(id)).toEqual(['2027-01-01', '2027-03-01']);
        expect((await pool.query(`SELECT * FROM cargos WHERE servicio_id = $1 AND vencimiento < '2027-02-01'`, [id])).rows)
            .toEqual(cargoOriginal);
        expect((await getServicioById(id))!.periodos).toEqual([{ desde: '2027-01-15', hasta: '2027-03-01' }]);
    });

    it('conserva el día habitual, genera lo de antes que faltaba y permite varios períodos', async () => {
        el('2027-03-20');
        const { id } = await crearServicio('2027-01-10');
        await servicios.desactivarServicio(id, '2027-02-11'); // el del 10/2 todavía no se generó
        await servicios.renovarServiciosVencidos();
        expect(await cargosDe(id)).toEqual(['2027-01-10', '2027-02-10']);
        await servicios.reactivarServicio(id, '2027-03-11');
        await servicios.renovarServiciosVencidos();
        expect(await cargosDe(id)).toEqual(['2027-01-10', '2027-02-10']);
        expect((await servicios.desactivarServicio(id, '2027-03-01')).ok).toBe(false); // se superpone

        el('2027-04-12');
        await servicios.renovarServiciosVencidos();
        await servicios.desactivarServicio(id, '2027-04-12');
        el('2027-06-12');
        await servicios.reactivarServicio(id, '2027-06-10');
        await servicios.renovarServiciosVencidos();
        expect(await cargosDe(id)).toEqual(['2027-01-10', '2027-02-10', '2027-04-10', '2027-06-10']);
        expect((await getServicioById(id))!.periodos).toHaveLength(2);
    });

    it('avisa los cargos en conflicto, no guarda sin confirmar, los conserva y permite quitarlos', async () => {
        el('2027-01-15');
        const { id } = await crearServicio('2027-01-01');
        el('2027-02-01');
        await servicios.renovarServiciosVencidos(); // genera el del 1/2
        el('2027-01-15');
        expect(await servicios.desactivarServicio(id, '2027-01-15')).toMatchObject({
            ok: false, cargosPosteriores: [{ vencimiento: '2027-02-01', monto: 1000 }],
        });
        expect((await getServicioById(id))!.periodos).toEqual([]);
        expect(await servicios.desactivarServicio(id, '2027-01-15', true)).toEqual({ ok: true });
        expect(await cargosDe(id)).toEqual(['2027-01-01', '2027-02-01']);

        const cargos = (await getCargos()).filter((c) => c.servicioId === id);
        expect(cargos.map((c) => c.sePuedeQuitar)).toEqual([true, false]);
        expect(await quitarCargo(cargos[0].id, 'Servicio desactivado')).toEqual({ ok: true });
        await servicios.reactivarServicio(id, '2027-03-01');
        el('2027-03-02');
        await servicios.renovarServiciosVencidos();
        expect(await cargosDe(id)).toEqual(['2027-01-01', '2027-03-01']); // el quitado no vuelve
    });

    it('no reactiva después de la finalización hasta que se la cambia', async () => {
        el('2027-01-15');
        const { id, datos } = await crearServicio('2027-01-01', { fechaFin: '2027-02-28' });
        await servicios.desactivarServicio(id, '2027-01-15');
        expect((await servicios.reactivarServicio(id, '2027-03-01')).ok).toBe(false);
        el('2027-03-10');
        expect((await servicios.reactivarServicio(id, '2027-02-01')).ok).toBe(false);
        expect(await servicios.editarServicio(id, { ...datos, fechaFin: '2027-12-31' })).toEqual({ ok: true });
        expect((await getServicioById(id))!.estadoEfectivo).toBe('PAUSADO'); // cambiarla no lo reactiva
        expect(await servicios.reactivarServicio(id, '2027-03-10')).toEqual({ ok: true });
        el('2027-04-01');
        await servicios.renovarServiciosVencidos();
        expect(await cargosDe(id)).toEqual(['2027-01-01', '2027-04-01']);
    });

    it('uno pausado antes de que existieran los períodos se reactiva sin cobrar lo atrasado', async () => {
        el('2027-03-20');
        const { id } = await crearServicio('2027-01-10');
        await pool.query(`UPDATE servicios SET estado = 'PAUSADO' WHERE id = $1`, [id]);
        expect((await servicios.reactivarServicio(id, '2027-03-19')).ok).toBe(false);
        expect(await servicios.reactivarServicio(id, '2027-04-05')).toEqual({ ok: true });
        expect((await getServicioById(id))!.estadoEfectivo).toBe('PAUSADO');
        el('2027-04-11');
        await servicios.renovarServiciosVencidos();
        expect(await cargosDe(id)).toEqual(['2027-01-10', '2027-04-10']);
    });

    const cobrar = async (id: string, monto: string) => {
        const { clienteId } = (await getServicioById(id))!;
        expect(await crearPago({
            clienteId, servicioId: id, fecha: new Date(), montoPagado: monto,
            monedaPago: 'ARS', metodoPago: 'TRANSFERENCIA',
        })).toMatchObject({ ok: true });
        const { rows } = await pool.query(
            'SELECT id FROM pagos WHERE servicio_id = $1 ORDER BY created_at DESC LIMIT 1', [id]
        );
        return rows[0].id as string;
    };
    const estadoPago = async (id: string) => {
        const servicio = (await getServicioById(id))!;
        // Siempre igual a lo que muestra Ingresos → Cargos.
        const vencidos = (await getCargos()).filter(
            (c) => c.servicioId === id && calcularEstadoCargo(c.monto, c.montoCubierto, c.vencimiento) === 'VENCIDO'
        );
        expect(servicio.estadoPago).toBe(vencidos.length > 0 ? 'ATRASADO' : 'AL_DIA');
        return servicio.estadoPago;
    };

    it('el estado de pago cambia al vencer, cobrar, anular y restaurar, sin tocar el servicio', async () => {
        el('2027-01-10');
        const { id } = await crearServicio('2027-01-10');
        expect(await estadoPago(id)).toBe('AL_DIA'); // vence hoy
        const antes = (await pool.query('SELECT * FROM servicios WHERE id = $1', [id])).rows;
        el('2027-01-11');
        expect(await estadoPago(id)).toBe('ATRASADO');
        await cobrar(id, '999,99');
        expect(await estadoPago(id)).toBe('ATRASADO'); // cobro parcial
        const pago = await cobrar(id, '0,01');
        expect(await estadoPago(id)).toBe('AL_DIA');
        expect(await anularPago(pago, 'Prueba de anulación')).toMatchObject({ ok: true });
        expect(await estadoPago(id)).toBe('ATRASADO');
        const { rows: [anulado] } = await pool.query('SELECT id FROM registros_anulados WHERE registro_id = $1', [pago]);
        expect(await restaurarPago(anulado.id)).toMatchObject({ ok: true });
        expect(await estadoPago(id)).toBe('AL_DIA');
        expect((await pool.query('SELECT * FROM servicios WHERE id = $1', [id])).rows).toEqual(antes);

        // El cron genera el siguiente, que vence hoy: sigue al día.
        el('2027-02-10');
        await servicios.renovarServiciosVencidos();
        expect(await cargosDe(id)).toEqual(['2027-01-10', '2027-02-10']);
        expect(await estadoPago(id)).toBe('AL_DIA');
        expect((await getServicioById(id))!.inicioPeriodoActual).toBe('2027-02-10');
        el('2027-02-11');
        expect(await estadoPago(id)).toBe('ATRASADO');

        // Finalizado sigue debiendo, pero ya no tiene un período en curso.
        await pool.query(`UPDATE servicios SET fecha_fin = '2027-02-15' WHERE id = $1`, [id]);
        el('2027-02-16');
        expect(await getServicioById(id)).toMatchObject({ estadoEfectivo: 'FINALIZADO', inicioPeriodoActual: null });
        expect(await estadoPago(id)).toBe('ATRASADO');
    });

    it('al quitar el cargo vencido de un período desactivado queda al día', async () => {
        el('2027-01-15');
        const { id } = await crearServicio('2027-01-10');
        await cobrar(id, '1000');
        el('2027-02-12');
        await servicios.renovarServiciosVencidos();
        expect(await servicios.desactivarServicio(id, '2027-02-10', true)).toEqual({ ok: true });
        expect(await estadoPago(id)).toBe('ATRASADO');
        expect((await getServicioById(id))!.inicioPeriodoActual).toBeNull();
        const cargo = (await getCargos()).find((c) => c.servicioId === id && c.sePuedeQuitar)!;
        expect(await quitarCargo(cargo.id, 'No corresponde')).toEqual({ ok: true });
        expect(await estadoPago(id)).toBe('AL_DIA');
    });

    // ─── Gastos fijos ───────────────────────────────────────────────────────

    type DatosGasto = Parameters<typeof gastos.crearGastoFijo>[0];
    const datosGasto = (inicio: string, cambios: Partial<DatosGasto> = {}): DatosGasto => ({
        nombre: `Prueba ${randomUUID()}`, categoria: 'OFICINA', monto: '1000', moneda: 'ARS',
        frecuencia: 'MENSUAL', origenFondos: 'ARQ', fechaInicio: dia(inicio), fechaFin: null, ...cambios,
    });
    async function crearGasto(datos: DatosGasto, confirmar = false) {
        expect(await gastos.crearGastoFijo(datos, confirmar)).toEqual({ ok: true });
        const { id } = (await getGastosFijos()).find((g) => g.nombre === datos.nombre)!;
        gastosFijos.push(id);
        return id;
    }
    const gastosDe = async (id: string) =>
        (await pool.query(
            `SELECT *, to_char(fecha AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS dia
             FROM gastos WHERE gasto_fijo_id = $1 ORDER BY gastos.fecha`, [id]
        )).rows;
    const diasDe = async (id: string) => (await gastosDe(id)).map((g) => g.dia);
    const cron = () => gastos.renovarGastosFijosVencidos();

    it.each([
        ['MENSUAL', ['2027-02-10', '2027-05-10']],
        ['MENSUAL_30_DIAS', ['2027-02-09', '2027-05-10']], // 9/2, (11/3, 10/4), 10/5
    ] as const)('gasto fijo %s: no genera nada mientras está desactivado', async (frecuencia, esperado) => {
        el('2027-02-15');
        const id = await crearGasto(datosGasto('2027-01-10', { frecuencia }));
        await cron();
        const antes = await gastosDe(id);
        await gastos.desactivarGastoFijo(id, '2027-02-15');
        expect((await getGastoFijoById(id))!.estadoEfectivo).toBe('PAUSADO');
        el('2027-04-20');
        await cron();
        expect(await gastosDe(id)).toEqual(antes);
        expect(await gastos.reactivarGastoFijo(id, '2027-04-20')).toEqual({ ok: true });
        await cron();
        expect(await gastosDe(id)).toEqual(antes);
        el('2027-05-12');
        await Promise.all([cron(), cron()]);
        expect(await diasDe(id)).toEqual(esperado);
    });

    it('gasto fijo anual: saltea el pago desactivado y conserva la fecha', async () => {
        el('2027-06-01');
        const id = await crearGasto(datosGasto('2026-03-10', { frecuencia: 'ANUAL' }));
        await cron();
        await gastos.desactivarGastoFijo(id, '2027-06-01');
        el('2028-06-01');
        await gastos.reactivarGastoFijo(id, '2028-06-01');
        await cron();
        expect(await diasDe(id)).toEqual(['2027-03-10']);
        el('2029-03-10');
        await cron();
        expect(await diasDe(id)).toEqual(['2027-03-10', '2029-03-10']);
    });

    it('desactivar avisa los gastos ya registrados y los conserva; las notas viejas no se borran', async () => {
        el('2027-03-20');
        const datos = datosGasto('2027-01-10');
        const id = await crearGasto(datos);
        await pool.query(`UPDATE gastos_fijos SET notas = 'Nota histórica' WHERE id = $1`, [id]);
        await cron();
        const antes = await gastosDe(id);
        expect(await gastos.desactivarGastoFijo(id, '2027-03-01')).toMatchObject({
            ok: false, gastosPosteriores: [{ fecha: '2027-03-10', monto: 1000 }],
        });
        expect((await getGastoFijoById(id))!.periodos).toEqual([]);
        expect(await gastos.desactivarGastoFijo(id, '2027-03-01', true)).toEqual({ ok: true });
        expect(await gastos.editarGastoFijo(id, { ...datos, monto: '1500' })).toEqual({ ok: true });
        expect(await gastosDe(id)).toEqual(antes);
        expect(await getGastoFijoById(id)).toMatchObject({ notas: 'Nota histórica', estadoEfectivo: 'PAUSADO', monto: 1500 });
    });

    // ─── Cuotas ─────────────────────────────────────────────────────────────

    it('$600.000 en 6 cuotas: descuenta de a una, entra en los totales y termina sola', async () => {
        el('2026-12-01');
        const id = await crearGasto(datosGasto('2026-12-10', { monto: '600.000', enCuotas: true, cuotas: '6' }));
        const inicial = (await getSaldoArq()).ars;
        expect(await getGastoFijoById(id)).toMatchObject({
            monto: 100000, montoTotal: 600000, cuotas: 6, cuotasPagadas: 0, fechaFin: '2027-05-10', frecuencia: 'MENSUAL',
        });
        const enTotales = async (mes: string) =>
            calcularGastosFijosDelMes([(await getGastoFijoById(id))!], dia(mes), null).totalMensualArs;
        expect(await Promise.all(['2026-11-01', '2026-12-01', '2027-05-01', '2027-06-01'].map(enTotales)))
            .toEqual([0, 100000, 100000, 0]);
        await cron();
        expect(await diasDe(id)).toEqual([]); // crearlo no descuenta nada

        el('2026-12-10');
        await Promise.all([cron(), cron(), cron()]);
        expect(await diasDe(id)).toEqual(['2026-12-10']);
        expect((await getSaldoArq()).ars).toBe(inicial - 100000);

        el('2027-08-01');
        await Promise.all([cron(), cron()]);
        const registradas = await gastosDe(id);
        expect(registradas.map((g) => [g.dia, g.numero_cuota])).toEqual([
            ['2026-12-10', 1], ['2027-01-10', 2], ['2027-02-10', 3],
            ['2027-03-10', 4], ['2027-04-10', 5], ['2027-05-10', 6],
        ]);
        expect(registradas[5].descripcion).toContain('(cuota 6 de 6)');
        expect((await getSaldoArq()).ars).toBe(inicial - 600000);
        expect(await getGastoFijoById(id)).toMatchObject({ cuotasPagadas: 6, estadoEfectivo: 'FINALIZADO' });
    });

    it('USD con redondeo y fin de mes: sale en USDC, suma justo el total y pide confirmar las vencidas', async () => {
        el('2027-03-31');
        const datos = datosGasto('2027-01-31', { monto: '100', moneda: 'USD', enCuotas: true, cuotas: 4 });
        expect(await gastos.crearGastoFijo(datos)).toMatchObject({
            ok: false, cuotasVencidas: ['2027-01-31', '2027-02-28', '2027-03-31'],
        });
        expect((await getGastosFijos()).some((g) => g.nombre === datos.nombre)).toBe(false);

        // Con USDC suficientes (los demás gastos de ARQ del clon también los usan)
        // no hace falta convertir pesos.
        expect(await registrarMovimientoCuenta({
            operacionId: randomUUID(), tipo: 'INGRESO', cuenta: 'ARQ', moneda: 'USDC', monto: '50000', fecha: dia('2026-12-01'),
        })).toEqual({ ok: true });
        el('2027-05-01');
        await cron();
        const inicial = await getSaldoArq();
        el('2027-03-31');
        const id = await crearGasto({ ...datos, monto: '100,03' }, true);
        el('2027-05-01');
        await cron();
        expect((await gastosDe(id)).map((g) => [g.dia, g.monto])).toEqual([
            ['2027-01-31', '25.01'], ['2027-02-28', '25.01'], ['2027-03-31', '25.01'], ['2027-04-30', '25.00'],
        ]);
        const final = await getSaldoArq();
        expect(final.usdc).toBeCloseTo(inicial.usdc - 100.03, 6);
        expect(final.ars).toBe(inicial.ars);
    });

    it('anular y restaurar una cuota actualiza saldo y plan, sin regenerarla ni duplicarla', async () => {
        el('2027-02-15');
        const datos = datosGasto('2027-01-10', { monto: '300', enCuotas: true, cuotas: 3 });
        const inicial = (await getSaldoArq()).ars;
        const id = await crearGasto(datos, true);
        await cron();
        const [primera, segunda] = await gastosDe(id);
        expect((await getSaldoArq()).ars).toBe(inicial - 200);

        expect(await gastos.anularGasto(primera.id, 'Prueba de anulación')).toEqual({ ok: true });
        expect((await getSaldoArq()).ars).toBe(inicial - 100);
        expect(await getGastoFijoById(id)).toMatchObject({ cuotasPagadas: 1, cuotasAnuladas: 1 });
        el('2027-04-01');
        await cron();
        expect((await gastosDe(id)).map((g) => g.numero_cuota)).toEqual([2, 3]);
        expect((await gastos.editarGastoFijo(id, { ...datos, monto: '600' })).ok).toBe(false);

        const anulada = (await getGastosAnulados()).find((g) => g.id === primera.id)!;
        const restauraciones = await Promise.all([1, 2].map(() => gastos.restaurarGasto(anulada.registroAnuladoId)));
        expect(restauraciones.filter((r) => r.ok)).toHaveLength(1);
        expect((await getSaldoArq()).ars).toBe(inicial - 300);
        expect(await getGastoFijoById(id)).toMatchObject({ cuotasPagadas: 3, cuotasAnuladas: 0 });

        await expect(pool.query(
            `INSERT INTO gastos (gasto_fijo_id, categoria, descripcion, monto, moneda, numero_cuota)
             VALUES ($1, 'OFICINA', 'Duplicada', 100, 'ARS', 2)`, [id]
        )).rejects.toMatchObject({ code: '23505' });

        // Corregir una cuota cambia sólo esa: ni las demás, ni el plan, ni su vínculo.
        const otras = async () => (await gastosDe(id)).filter((g) => g.id !== segunda.id);
        const antes = await otras();
        const gasto = {
            gastoFijoId: id, categoria: 'OFICINA', descripcion: segunda.descripcion, monto: 100,
            moneda: 'ARS', fecha: segunda.fecha, origenFondos: 'ARQ',
        } as const;
        expect((await gastos.editarGasto(segunda.id, { ...gasto, gastoFijoId: undefined })).ok).toBe(false);
        expect(await gastos.editarGasto(segunda.id, { ...gasto, monto: 150, moneda: 'USD', notas: 'Comprobante' })).toEqual({ ok: true });
        expect((await gastosDe(id))[1]).toMatchObject({ monto: '150.00', moneda: 'ARS', numero_cuota: 2, notas: 'Comprobante' });
        expect(await otras()).toEqual(antes);
        expect((await getSaldoArq()).ars).toBe(inicial - 350);
        expect(await getGastoFijoById(id)).toMatchObject({ montoTotal: 300, cuotasPagadas: 3, totalPagado: 350 });
        await cron();
        expect(await gastosDe(id)).toHaveLength(3);
    });

    it('el plan se edita libremente hasta la primera cuota y después sólo lo que no lo cambia', async () => {
        el('2027-01-05');
        const datos = datosGasto('2027-01-10', { monto: '300', enCuotas: true, cuotas: 3 });
        const id = await crearGasto(datos);
        const nuevo = { ...datos, monto: '1000', cuotas: 4, fechaInicio: dia('2027-01-20') };
        expect(await gastos.editarGastoFijo(id, nuevo)).toEqual({ ok: true });
        expect(await getGastoFijoById(id)).toMatchObject({
            montoTotal: 1000, cuotas: 4, fechaFin: '2027-04-20', proximoVencimiento: dia('2027-01-20'),
        });
        expect((await gastos.editarGastoFijo(id, { ...nuevo, estado: 'FINALIZADO' })).ok).toBe(false);

        el('2027-01-20');
        await cron();
        const pagada = await gastosDe(id);
        for (const cambio of [{ monto: '2000' }, { cuotas: 6 }, { moneda: 'USD' as const }, { fechaInicio: dia('2027-02-20') }, { enCuotas: false }]) {
            expect((await gastos.editarGastoFijo(id, { ...nuevo, ...cambio })).ok).toBe(false);
        }
        expect(await gastos.editarGastoFijo(id, { ...nuevo, origenFondos: 'CUENTA' })).toEqual({ ok: true });
        expect(await gastosDe(id)).toEqual(pagada);
        el('2027-02-20');
        await cron();
        expect((await gastosDe(id)).map((g) => [g.numero_cuota, g.monto, g.origen_fondos]))
            .toEqual([[1, '250.00', 'ARQ'], [2, '250.00', 'CUENTA']]);
    });

    it('pasar un gasto fijo a cuotas no vuelve a pagar lo ya registrado', async () => {
        el('2027-02-15');
        const datos = datosGasto('2027-01-10');
        const id = await crearGasto(datos);
        await cron();
        const antes = await gastosDe(id);
        const plan = { ...datos, monto: '300', enCuotas: true, cuotas: 3 };
        expect(await gastos.editarGastoFijo(id, { ...plan, fechaInicio: dia('2027-02-10') }, true)).toMatchObject({
            ok: false, error: expect.stringContaining('Ya hay un gasto registrado'),
        });
        expect(await gastos.editarGastoFijo(id, { ...plan, fechaInicio: dia('2027-03-10') })).toEqual({ ok: true });
        el('2027-03-10');
        await cron();
        const despues = await gastosDe(id);
        expect(despues.slice(0, 1)).toEqual(antes);
        expect(despues.map((g) => [g.dia, g.numero_cuota])).toEqual([['2027-02-10', null], ['2027-03-10', 1]]);
    });

    it('un plan no se desactiva, reactiva ni finaliza a mano: registra todas las cuotas en su fecha', async () => {
        el('2027-01-15');
        const datos = datosGasto('2027-01-10', { monto: '300', enCuotas: true, cuotas: 3 });
        const id = await crearGasto(datos, true);
        const intentar = async () => {
            const hoy = new Date().toISOString().slice(0, 10);
            expect(await gastos.desactivarGastoFijo(id, hoy, true)).toEqual({ ok: false, error: PLAN_NO_SE_DESACTIVA });
            expect(await gastos.reactivarGastoFijo(id, hoy)).toEqual({ ok: false, error: PLAN_NO_SE_DESACTIVA });
            expect((await gastos.editarGastoFijo(id, { ...datos, estado: 'FINALIZADO' })).ok).toBe(false);
            expect(await getGastoFijoById(id)).toMatchObject({ estado: 'ACTIVO', periodos: [], fechaFin: '2027-03-10' });
        };
        await intentar();
        await cron();
        await intentar();
        el('2027-06-01');
        await cron();
        await intentar();
        expect((await gastosDe(id)).map((g) => [g.dia, g.numero_cuota, g.monto])).toEqual([
            ['2027-01-10', 1, '100.00'], ['2027-02-10', 2, '100.00'], ['2027-03-10', 3, '100.00'],
        ]);
    });

    it('un gasto desactivado, o con la reactivación programada, no se puede pasar a cuotas', async () => {
        el('2027-01-15');
        const datos = datosGasto('2027-01-10');
        const plan = { ...datos, monto: '300', enCuotas: true, cuotas: 3, fechaInicio: dia('2027-05-10') };
        const id = await crearGasto(datos);
        await gastos.desactivarGastoFijo(id, '2027-01-15');
        expect((await gastos.editarGastoFijo(id, plan)).ok).toBe(false);
        await gastos.reactivarGastoFijo(id, '2027-03-01');
        expect((await gastos.editarGastoFijo(id, plan)).ok).toBe(false);
        el('2027-03-01');
        expect(await gastos.editarGastoFijo(id, plan)).toEqual({ ok: true });
        el('2027-08-01');
        await cron();
        expect(await diasDe(id)).toEqual(['2027-05-10', '2027-06-10', '2027-07-10']);
    });

    it('un plan sin cuotas se elimina dejando copia; con alguna registrada, aunque esté anulada, no', async () => {
        el('2027-02-15');
        const comun = datosGasto('2027-01-10');
        const sinCuotas = await crearGasto(comun);
        await cron(); // un gasto de antes de ser un plan: tiene que quedar intacto
        const [previo] = await gastosDe(sinCuotas);
        await gastos.editarGastoFijo(sinCuotas, {
            ...comun, monto: '300', enCuotas: true, cuotas: 3, fechaInicio: dia('2027-03-10'),
        });
        expect(await gastos.eliminarGastoFijo(sinCuotas)).toEqual({ ok: true });
        expect(await getGastoFijoById(sinCuotas)).toBeNull();
        expect((await gastos.eliminarGastoFijo(sinCuotas)).ok).toBe(false);
        const { rows: copias } = await pool.query(
            'SELECT tabla, datos_anteriores, datos_nuevos FROM historial_ediciones WHERE registro_id = $1', [sinCuotas]
        );
        expect(copias).toMatchObject([{
            tabla: 'gastos_fijos', datos_nuevos: { eliminado: true },
            datos_anteriores: { nombre: comun.nombre, cuotas: 3, monto_total: 300, gastos: [previo.id] },
        }]);
        const { rows: [suelto] } = await pool.query('SELECT * FROM gastos WHERE id = $1', [previo.id]);
        expect(suelto).toMatchObject({ monto: previo.monto, fecha: previo.fecha, origen_fondos: 'ARQ', gasto_fijo_id: null });
        await pool.query('DELETE FROM gastos WHERE id = $1', [previo.id]);
        el('2027-04-01');
        await cron();
        expect(await gastosDe(sinCuotas)).toEqual([]);

        const id = await crearGasto(datosGasto('2027-03-10', { monto: '300', enCuotas: true, cuotas: 3 }), true);
        await cron();
        const [cuota] = await gastosDe(id);
        expect((await gastos.eliminarGastoFijo(id)).ok).toBe(false);
        await gastos.anularGasto(cuota.id, 'Prueba de anulación');
        expect((await gastos.eliminarGastoFijo(id)).ok).toBe(false);
        expect(await getGastoFijoById(id)).toMatchObject({ cuotasPagadas: 0, cuotasAnuladas: 1, cuotas: 3 });
    });

    it('eliminar un plan mientras el cron registra su primera cuota nunca deja una cuota suelta', async () => {
        el('2027-03-10');
        for (let i = 0; i < 5; i++) {
            const id = await crearGasto(datosGasto('2027-03-10', { monto: '300', enCuotas: true, cuotas: 3 }), true);
            const { nombre } = (await getGastoFijoById(id))!;
            const [eliminado] = await Promise.all([gastos.eliminarGastoFijo(id), cron()]);
            const { rows } = await pool.query('SELECT gasto_fijo_id FROM gastos WHERE descripcion LIKE $1', [`${nombre}%`]);
            expect(rows).toEqual(eliminado.ok ? [] : [{ gasto_fijo_id: id }]);
        }
    });

    // ─── Saldos ─────────────────────────────────────────────────────────────

    it('Mercado Pago puede quedar negativo con un gasto, una transferencia, una reposición y una cuota', async () => {
        vi.useRealTimers();
        const fecha = new Date();
        const hoy = new Date(Date.UTC(fecha.getUTCFullYear(), fecha.getUTCMonth(), fecha.getUTCDate()));
        const saldo = async () => (await getDisponibleEnCuenta())!.total;
        const inicial = await saldo();
        const totalMes = async () => (await getTotalGastosMes()).find((t) => t.moneda === 'ARS')!.total;
        const monto = Math.ceil(Math.abs(inicial)) + 1000000;

        const descripcion = `Prueba ${randomUUID()}`;
        await gastos.crearGasto({ categoria: 'OTRO', descripcion, monto, moneda: 'ARS', fecha: hoy, origenFondos: 'CUENTA' });
        expect(await saldo()).toBeCloseTo(inicial - monto, 2);
        expect(await saldo()).toBeLessThan(0);

        const operacionId = randomUUID();
        expect(await registrarMovimientoCuenta({
            tipo: 'TRANSFERENCIA', cuenta: 'CUENTA', destino: 'ARQ', moneda: 'ARS', monto: 5000, fecha: hoy, operacionId,
        })).toEqual({ ok: true });
        expect(await saldo()).toBeCloseTo(inicial - monto - 5000, 2);

        const { rows: [integrante] } = await pool.query(`INSERT INTO integrantes (nombre) VALUES ($1) RETURNING id`, [descripcion]);
        await crearDeuda({ integranteId: integrante.id, descripcion, montoTotal: 7000, moneda: 'ARS', fecha: hoy });
        const { rows: [deuda] } = await pool.query('SELECT id FROM deudas WHERE integrante_id = $1', [integrante.id]);
        expect((await reponerDeuda(deuda.id, { montoPagado: 7000, monedaPago: 'ARS', origenFondos: 'CUENTA', fecha: hoy })).ok)
            .toBe(true);
        expect(await saldo()).toBeCloseTo(inicial - monto - 12000, 2);

        await cron(); // primero lo que ya estuviera vencido en el clon
        const antes = { saldo: await saldo(), mes: await totalMes() };
        const id = await crearGasto(
            { ...datosGasto('2027-01-01', { monto: '9000', enCuotas: true, cuotas: 3, origenFondos: 'CUENTA' }), fechaInicio: hoy },
            true
        );
        await cron();
        expect(await diasDe(id)).toHaveLength(1);
        expect(await saldo()).toBeCloseTo(antes.saldo - 3000, 2);
        expect(await totalMes()).toBeCloseTo(antes.mes + 3000, 2); // Gestión General: sólo la cuota

        await pool.query('DELETE FROM deudas WHERE id = $1', [deuda.id]);
        await pool.query('DELETE FROM integrantes WHERE id = $1', [integrante.id]);
        await pool.query('DELETE FROM transferencias_cuenta WHERE id = $1', [operacionId]);
        await pool.query('DELETE FROM gastos WHERE descripcion = $1', [descripcion]);
    });
});
