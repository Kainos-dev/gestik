import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Sólo contra una base local aislada: un clon descartable. Los crons recorren
// todo, así que también generan cargos, gastos y vencimientos del clon.
const url = process.env.GESTIK_DB_AVISOS_PRUEBAS;
if (url) {
    const destino = new URL(url);
    if (destino.hostname !== 'localhost' || destino.pathname !== '/gestik_avisos_test') {
        throw new Error('Usá una base local aislada llamada gestik_avisos_test.');
    }
}

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
// Sin consultar la API: la cotización cripto la fija cada prueba.
const cripto = vi.hoisted(() => ({ venta: 1500 }));
vi.mock('@/lib/cotizacion-cripto', () => {
    const cotizacion = async () => ({
        venta: cripto.venta, actualizadaAt: new Date().toISOString(), desactualizada: false,
    });
    return {
        obtenerCotizacionCripto: cotizacion,
        getCotizacionCriptoDelRequest: cotizacion,
        getUltimaCotizacionCripto: cotizacion,
    };
});

describe.skipIf(!url)('Pagos manuales y avisos en PostgreSQL local', async () => {
    process.env.DATABASE_URL = url;
    const { pool } = await import('@/lib/db');
    const gastos = await import('@/features/gastos/actions');
    const { getGastosFijos, getGastoFijoById, getGastosAnulados, getGastos } = await import('@/features/gastos/queries');
    const { pagosPendientes } = await import('@/features/gastos/vencimientos');
    const { getDisponibleEnCuenta, getCajaDeAhorro, getSaldoArq, getMovimientosPorDia } =
        await import('@/features/balance-mensual/queries');
    const { registrarMovimientoCuenta } = await import('@/features/balance-mensual/actions');
    const { getAvisos, leerAvisos, getAvisosResueltos } = await import('@/features/avisos/queries');
    const { sincronizarAvisos } = await import('@/features/avisos/sincronizar');
    const { consultarAvisos, leerEventosDeAvisos } = await import('@/features/avisos/consulta');
    const { getCotizacionCriptoDelRequest } = await import('@/lib/cotizacion-cripto');
    const { capacidadArqUsd, redondearCapacidad } = await import('@/features/balance-mensual/arq');
    const servicios = await import('@/features/services/actions');
    const { crearPago, anularPago, restaurarPago } = await import('@/features/pagos/actions');
    const { getDatosGestion } = await import('@/features/finanzas/gestion');
    const { periodoDe, primerosDias, resumir } = await import('@/features/finanzas/resumen');

    const dia = (fecha: string) => new Date(`${fecha}T00:00:00Z`);
    const el = (fecha: string, hora = '15:00') => vi.setSystemTime(new Date(`${fecha}T${hora}:00Z`));
    const fijos: string[] = [];
    const clientes: string[] = [];
    const movimientos: string[] = [];

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        cripto.venta = 1500;
    });
    afterEach(async () => {
        vi.useRealTimers();
        await pool.query(`DELETE FROM registros_anulados WHERE datos->>'gasto_fijo_id' = ANY($1)`, [fijos]);
        const { rows } = await pool.query('SELECT id FROM vencimientos_gasto_fijo WHERE gasto_fijo_id = ANY($1)', [fijos]);
        await pool.query('DELETE FROM gastos WHERE gasto_fijo_id = ANY($1)', [fijos]);
        await pool.query('DELETE FROM vencimientos_gasto_fijo WHERE id = ANY($1)', [rows.map((r) => r.id)]);
        await pool.query('DELETE FROM gastos_fijos WHERE id = ANY($1)', [fijos]);
        await pool.query('DELETE FROM historial_ediciones WHERE registro_id = ANY($1)', [fijos]);
        await pool.query(`DELETE FROM registros_anulados WHERE datos->>'cliente_id' = ANY($1)`, [clientes]);
        for (const tabla of ['pagos', 'cargos', 'servicios']) {
            await pool.query(`DELETE FROM ${tabla} WHERE cliente_id = ANY($1)`, [clientes]);
        }
        await pool.query('DELETE FROM clientes WHERE id = ANY($1)', [clientes]);
        await pool.query('DELETE FROM movimientos_cuenta WHERE id = ANY($1)', [movimientos]);
        await pool.query('DELETE FROM avisos_eventos');
        await pool.query('DELETE FROM avisos');
        fijos.length = clientes.length = movimientos.length = 0;
    });
    afterAll(() => pool.end());

    const base = (inicio: string, cambios: object = {}) => ({
        nombre: `Prueba ${randomUUID()}`, categoria: 'OFICINA' as const, monto: '1000', moneda: 'ARS' as 'ARS' | 'USD',
        frecuencia: 'MENSUAL' as 'MENSUAL' | 'MENSUAL_30_DIAS' | 'ANUAL', origenFondos: 'CUENTA' as 'CUENTA' | 'ARQ',
        modalidadPago: 'MANUAL' as 'MANUAL' | 'AUTOMATICO', fechaInicio: dia(inicio), fechaFin: null as string | null,
        ...cambios,
    });
    async function crear(datos: ReturnType<typeof base>, confirmar = false) {
        expect(await gastos.crearGastoFijo(datos, confirmar)).toEqual({ ok: true });
        const { id } = (await getGastosFijos()).find((g) => g.nombre === datos.nombre)!;
        fijos.push(id);
        return id;
    }
    const cron = () => gastos.renovarGastosFijosVencidos();
    const fijo = async (id: string) => (await getGastoFijoById(id))!;
    const estados = async (id: string) =>
        (await fijo(id)).vencimientos.map((v) => `${v.vencimiento} ${v.estado}`);
    const gastosDe = async (id: string) =>
        (await pool.query(
            `SELECT id, to_char(fecha AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS fecha, monto::float, moneda, origen_fondos,
                    numero_cuota, vencimiento_id
             FROM gastos WHERE gasto_fijo_id = $1 ORDER BY gastos.fecha`,
            [id]
        )).rows;
    const pagar = (id: string, vencimiento: string, cambios: object = {}) =>
        gastos.registrarPagoManual({
            gastoFijoId: id, vencimiento, fecha: new Date(), monto: '1000', origenFondos: 'CUENTA', ...cambios,
        });
    const cuenta = async () => (await getDisponibleEnCuenta())!.total;
    const avisosDe = async (id: string) =>
        (await getAvisos()).pendientes.filter((a) => a.tipo === 'PAGO' && a.gastoFijoId === id);

    // ─── Pago manual ────────────────────────────────────────────────────────

    it('el cron crea el vencimiento sin descontar nada, y correrlo muchas veces no lo duplica', async () => {
        el('2027-03-01');
        const id = await crear(base('2027-01-10'));
        await cron();
        const antes = await cuenta();

        el('2027-03-20');
        await Promise.all([cron(), cron(), cron()]);
        expect((await cron()).vencimientosCreados).toBe(0);
        expect(await estados(id)).toEqual(['2027-02-10 PENDIENTE', '2027-03-10 PENDIENTE']);
        expect(await gastosDe(id)).toEqual([]);
        expect(await cuenta()).toBe(antes);
        expect((await fijo(id)).proximoVencimiento).toEqual(dia('2027-04-10'));
    });

    it('descuenta una sola vez aunque se registre varias veces a la vez', async () => {
        el('2027-03-20');
        const id = await crear(base('2027-01-10', { fechaFin: '2027-02-28' }));
        await cron();
        const antes = await cuenta();

        const intentos = await Promise.all(Array.from({ length: 5 }, () => pagar(id, '2027-02-10', { monto: '1.050,50' })));
        expect(intentos.filter((r) => r.ok)).toHaveLength(1);
        expect(await pagar(id, '2027-02-10')).toMatchObject({ ok: false, error: expect.stringContaining('ya estaba pagado') });
        expect(await cuenta()).toBeCloseTo(antes - 1050.5, 2);
        // Cuenta en el día del pago; el vencimiento no cambia.
        expect(await gastosDe(id)).toMatchObject([{ fecha: '2027-03-20', monto: 1050.5, origen_fondos: 'CUENTA' }]);
        expect(await estados(id)).toEqual(['2027-02-10 PAGADO']);

        // La base también lo impide, sin pasar por la acción.
        const [{ vencimiento_id }] = await gastosDe(id);
        await expect(
            pool.query(
                `INSERT INTO gastos (categoria, descripcion, monto, fecha, vencimiento_id) VALUES ('OTRO', 'x', 1, now(), $1)`,
                [vencimiento_id]
            )
        ).rejects.toMatchObject({ code: '23505' });
    });

    it('anular devuelve la plata y la obligación; restaurar las vuelve a cerrar; no se puede restaurar sobre otro pago', async () => {
        el('2027-03-20');
        const id = await crear(base('2027-02-10', { fechaFin: '2027-03-31' }));
        await cron();
        const antes = await cuenta();
        await pagar(id, '2027-03-10');
        const [original] = await gastosDe(id);

        expect(await gastos.anularGasto(original.id, 'No se pagó')).toEqual({ ok: true });
        expect(await cuenta()).toBe(antes);
        expect(await estados(id)).toEqual(['2027-03-10 PENDIENTE']);
        expect(await avisosDe(id)).toHaveLength(1);
        await cron();
        expect(await estados(id)).toEqual(['2027-03-10 PENDIENTE']);

        const anulado = (await getGastosAnulados()).find((g) => g.id === original.id)!;
        expect(await gastos.restaurarGasto(anulado.registroAnuladoId)).toEqual({ ok: true });
        expect(await gastosDe(id)).toEqual([original]);
        expect(await cuenta()).toBe(antes - 1000);
        expect(await avisosDe(id)).toEqual([]);

        // Anulado y pagado de nuevo: el anulado ya no puede volver.
        await gastos.anularGasto(original.id, 'Estaba mal');
        expect(await pagar(id, '2027-03-10', { monto: '900' })).toEqual({ ok: true });
        const otra = (await getGastosAnulados()).find((g) => g.id === original.id)!;
        expect((await gastos.restaurarGasto(otra.registroAnuladoId)).ok).toBe(false);
        expect(await cuenta()).toBe(antes - 900);
        expect((await gastosDe(id)).map((g) => g.monto)).toEqual([900]);
    });

    it('se puede pagar antes de que corra el cron y por adelantado, sin que se repita', async () => {
        el('2027-03-10', '04:00'); // ya es el 10 en Argentina y el cron todavía no corrió
        const id = await crear(base('2027-02-10'));
        expect((await fijo(id)).vencimientos).toEqual([]);
        expect(await pagar(id, '2027-03-10')).toEqual({ ok: true });
        expect((await pagar(id, '2027-05-10')).ok).toBe(false); // sólo el próximo
        expect(await pagar(id, '2027-04-10')).toEqual({ ok: true });
        expect((await fijo(id)).proximoVencimiento).toEqual(dia('2027-05-10'));

        el('2027-04-20');
        await cron();
        expect(await estados(id)).toEqual(['2027-03-10 PAGADO', '2027-04-10 PAGADO']);
        expect(await gastosDe(id)).toHaveLength(2);
    });

    it('un pago adelantado a la vez que corre el cron deja un solo vencimiento', async () => {
        el('2027-03-10');
        const id = await crear(base('2027-02-10'));
        const [pago] = await Promise.all([pagar(id, '2027-03-10'), cron(), cron()]);
        expect(pago).toEqual({ ok: true });
        expect(await estados(id)).toEqual(['2027-03-10 PAGADO']);
        expect(await gastosDe(id)).toHaveLength(1);
    });

    it('rechaza fechas futuras, importes inválidos y vencimientos que no existen', async () => {
        el('2027-03-20');
        const id = await crear(base('2027-02-10'));
        const antes = await cuenta();
        for (const cambios of [{ fecha: dia('2027-03-21') }, { monto: '0' }, { monto: '1,500.50' }]) {
            expect((await pagar(id, '2027-03-10', cambios)).ok).toBe(false);
        }
        expect((await pagar(id, '2027-03-11')).ok).toBe(false);
        expect((await pagar(randomUUID(), '2027-03-10')).ok).toBe(false);
        expect(await gastosDe(id)).toEqual([]);
        expect(await cuenta()).toBe(antes);
    });

    it('en dólares descuenta USDC de ARQ, no los pesos, y conserva la moneda del vencimiento', async () => {
        el('2027-03-20');
        const datos = base('2027-02-10', { moneda: 'USD', monto: '20', origenFondos: 'ARQ', fechaFin: '2027-03-31' });
        const id = await crear(datos);
        await cron();
        await gastos.editarGastoFijo(id, { ...datos, moneda: 'ARS', monto: '30000' });
        const antes = [await getSaldoArq(), await cuenta(), (await getCajaDeAhorro())!.total] as const;

        expect((await pagar(id, '2027-03-10', { monto: '20', origenFondos: 'CAJA_AHORRO' })).ok).toBe(false);
        expect(await pagar(id, '2027-03-10', { monto: '20', origenFondos: 'ARQ' })).toEqual({ ok: true });
        expect([await getSaldoArq(), await cuenta(), (await getCajaDeAhorro())!.total]).toEqual([
            { ars: antes[0].ars, usdc: antes[0].usdc - 20 }, antes[1], antes[2],
        ]);

        // Corregir el gasto tampoco le cambia la moneda.
        const gasto = (await getGastos()).find((g) => g.gastoFijoId === id)!;
        expect(await gastos.editarGasto(gasto.id, {
            gastoFijoId: id, categoria: gasto.categoria, descripcion: gasto.descripcion, monto: 21, moneda: 'ARS',
            fecha: gasto.fecha, origenFondos: 'ARQ',
        })).toEqual({ ok: true });
        expect((await getSaldoArq()).usdc).toBeCloseTo(antes[0].usdc - 21, 6);
        expect(await gastos.editarGasto(gasto.id, {
            categoria: gasto.categoria, descripcion: gasto.descripcion, monto: 21, moneda: 'ARS',
            fecha: gasto.fecha, origenFondos: 'ARQ',
        })).toMatchObject({ ok: false });
    });

    it('avisa si un gasto suelto parece un pago pendiente, y sólo lo guarda al confirmar', async () => {
        el('2027-03-20');
        const datos = base('2027-02-10', { monto: '98765,43' });
        const id = await crear(datos);
        await cron();
        const descripcion = `Suelto ${randomUUID()}`;
        const suelto = {
            categoria: 'OTRO' as const, descripcion, monto: 98765.43, moneda: 'ARS' as const, fecha: new Date(),
            origenFondos: 'CUENTA' as const,
        };
        expect(await gastos.crearGasto(suelto)).toMatchObject({ ok: false, parecido: { vencimiento: '2027-03-10' } });
        expect((await getGastos()).some((g) => g.descripcion === descripcion)).toBe(false);
        expect(await gastos.crearGasto(suelto, true)).toEqual({ ok: true });
        expect(await estados(id)).toEqual(['2027-03-10 PENDIENTE']); // nunca se asocia solo
        await pool.query('DELETE FROM gastos WHERE descripcion = $1', [descripcion]);
    });

    // ─── Modalidad ──────────────────────────────────────────────────────────

    it('cambiar la modalidad no mueve la fecha, no toca lo registrado y no repite nada', async () => {
        el('2027-03-20');
        const datos = base('2027-01-10', { modalidadPago: 'AUTOMATICO' });
        const id = await crear(datos);
        await cron();
        const registrados = await gastosDe(id);
        const proximo = (await fijo(id)).proximoVencimiento;
        expect(registrados.map((g) => [g.fecha, g.vencimiento_id])).toEqual([['2027-02-10', null], ['2027-03-10', null]]);

        expect(await gastos.editarGastoFijo(id, { ...datos, modalidadPago: 'MANUAL' })).toEqual({ ok: true });
        await cron();
        expect(await gastosDe(id)).toEqual(registrados);
        expect(await fijo(id)).toMatchObject({ modalidadPago: 'MANUAL', proximoVencimiento: proximo, vencimientos: [] });

        el('2027-04-12');
        await cron();
        expect(await gastosDe(id)).toEqual(registrados);
        expect(await estados(id)).toEqual(['2027-04-10 PENDIENTE']);

        // De vuelta a automático: lo pendiente (también lo que el cron no llegó a crear) sigue siendo manual.
        el('2027-05-10');
        expect(await gastos.editarGastoFijo(id, { ...datos, modalidadPago: 'AUTOMATICO' })).toEqual({ ok: true });
        await cron();
        expect(await estados(id)).toEqual(['2027-04-10 PENDIENTE', '2027-05-10 PENDIENTE']);
        expect(await gastosDe(id)).toEqual(registrados);
        expect(await pagar(id, '2027-04-10')).toEqual({ ok: true });

        el('2027-06-10');
        await cron();
        expect((await gastosDe(id)).map((g) => g.fecha)).toEqual(['2027-02-10', '2027-03-10', '2027-05-10', '2027-06-10']);
        expect(await avisosDe(id)).toHaveLength(1);
    });

    it('editar sin mandar la modalidad la conserva', async () => {
        el('2027-03-20');
        const datos = base('2027-03-10');
        const id = await crear(datos);
        expect(await gastos.editarGastoFijo(id, { ...datos, modalidadPago: undefined, monto: '2000' })).toEqual({ ok: true });
        expect((await fijo(id)).modalidadPago).toBe('MANUAL');
    });

    it.each(['AUTOMATICO', 'MANUAL'] as const)(
        'cambiar el inicio o la frecuencia no vuelve a generar meses ya generados (%s)',
        async (modalidadPago) => {
            for (const cambio of [
                { fechaInicio: dia('2027-01-16') }, { fechaInicio: dia('2026-06-03') }, { frecuencia: 'MENSUAL_30_DIAS' as const },
            ]) {
                el('2027-05-20');
                const datos = base('2027-01-15', { modalidadPago });
                const id = await crear(datos);
                await cron();
                const antes = [await gastosDe(id), await estados(id)];
                const total = antes[0].length + antes[1].length;
                expect(total).toBe(4); // febrero a mayo

                expect(await gastos.editarGastoFijo(id, { ...datos, ...cambio })).toEqual({ ok: true });
                await cron();
                await cron();
                expect([await gastosDe(id), await estados(id)]).toEqual(antes);

                el('2027-06-20');
                await cron();
                expect((await gastosDe(id)).length + (await estados(id)).length).toBe(5); // y junio, una vez
            }
        }
    );

    it('tampoco si lo último generado se anuló', async () => {
        el('2027-03-20');
        const datos = base('2027-02-15', { modalidadPago: 'AUTOMATICO' });
        const id = await crear(datos);
        await cron();
        await gastos.anularGasto((await gastosDe(id))[0].id, 'No se debitó');
        await gastos.editarGastoFijo(id, { ...datos, fechaInicio: dia('2027-02-16') });
        await cron();
        expect(await gastosDe(id)).toEqual([]);
        expect((await fijo(id)).proximoVencimiento).toEqual(dia('2027-04-16'));
    });

    // ─── Desactivar, finalizar, eliminar y cuotas ───────────────────────────

    it('desactivar avisa lo pendiente y lo conserva; reactivar no genera lo omitido; descartar pide motivo', async () => {
        el('2027-03-12');
        const id = await crear(base('2027-02-10'));
        await cron();
        expect(await gastos.desactivarGastoFijo(id, '2027-03-01')).toMatchObject({
            ok: false, gastosPosteriores: [{ fecha: '2027-03-10', pendiente: true }],
        });
        expect(await gastos.desactivarGastoFijo(id, '2027-03-01', true)).toEqual({ ok: true });

        el('2027-05-12');
        await cron();
        expect(await estados(id)).toEqual(['2027-03-10 PENDIENTE']);
        expect(await avisosDe(id)).toHaveLength(1);
        expect((await gastos.descartarVencimiento(id, '2027-03-10', ' ')).ok).toBe(false);
        expect(await gastos.descartarVencimiento(id, '2027-03-10', 'Se dio de baja')).toEqual({ ok: true });
        expect((await gastos.descartarVencimiento(id, '2027-03-10', 'Se dio de baja')).ok).toBe(false);
        expect((await pagar(id, '2027-03-10')).ok).toBe(false);
        expect(await avisosDe(id)).toEqual([]);

        expect(await gastos.reactivarGastoFijo(id, '2027-05-12')).toEqual({ ok: true });
        el('2027-06-12');
        await cron();
        expect(await estados(id)).toEqual(['2027-03-10 DESCARTADO', '2027-06-10 PENDIENTE']);
    });

    it('la finalización no borra vencimientos, el último se puede pagar y no genera más', async () => {
        el('2027-04-12');
        const datos = base('2027-02-10');
        const id = await crear(datos);
        await cron();
        expect(await gastos.editarGastoFijo(id, { ...datos, fechaFin: '2027-03-31' })).toMatchObject({
            ok: false, gastosPosteriores: [{ fecha: '2027-04-10', pendiente: true }],
        });
        expect(await gastos.editarGastoFijo(id, { ...datos, fechaFin: '2027-03-31' }, true)).toEqual({ ok: true });
        el('2027-06-12');
        await cron();
        expect((await fijo(id)).estadoEfectivo).toBe('FINALIZADO');
        expect(await estados(id)).toEqual(['2027-03-10 PENDIENTE', '2027-04-10 PENDIENTE']);
        expect(await pagar(id, '2027-04-10')).toEqual({ ok: true });
        expect(await avisosDe(id)).toMatchObject([{ vencimiento: '2027-03-10' }]);
    });

    it('con algo sin pagar no se elimina; resuelto, se elimina y conserva el gasto y el historial', async () => {
        el('2027-03-12');
        const id = await crear(base('2027-02-10'));
        expect((await gastos.eliminarGastoFijo(id)).ok).toBe(false); // aunque el cron no haya corrido
        await pagar(id, '2027-03-10');
        const [gasto] = await gastosDe(id);
        expect(await gastos.eliminarGastoFijo(id)).toEqual({ ok: true });
        const { rows: [fila] } = await pool.query(
            `SELECT g.gasto_fijo_id, v.gasto_fijo_id AS fijo, v.nombre, v.vencimiento::text
             FROM gastos g JOIN vencimientos_gasto_fijo v ON v.id = g.vencimiento_id WHERE g.id = $1`,
            [gasto.id]
        );
        expect(fila).toMatchObject({ gasto_fijo_id: null, fijo: null, vencimiento: '2027-03-10' });
        await pool.query('DELETE FROM gastos WHERE id = $1', [gasto.id]);
        await pool.query('DELETE FROM vencimientos_gasto_fijo WHERE id = $1', [gasto.vencimiento_id]);
    });

    it('plan de cuotas manual: importes exactos, número por vencimiento y compromiso firme', async () => {
        el('2027-03-12');
        const datos = base('2027-02-10', { monto: '100', enCuotas: true, cuotas: 3 });
        expect(await gastos.crearGastoFijo(datos)).toMatchObject({ ok: false, cuotasVencidas: ['2027-02-10', '2027-03-10'] });
        const id = await crear(datos, true);
        await cron();
        const pendientes = async (hasta: string) =>
            pagosPendientes(await fijo(id), hasta).map((p) => [p.numeroCuota, p.monto]);
        expect(await pendientes('2027-12-31')).toEqual([[1, 33.34], [2, 33.33], [3, 33.33]]);

        // Una cuota vencida, aunque no esté pagada, ya bloquea el plan.
        expect((await gastos.editarGastoFijo(id, { ...datos, monto: '200' }, true)).ok).toBe(false);
        expect((await gastos.eliminarGastoFijo(id)).ok).toBe(false);
        expect((await gastos.desactivarGastoFijo(id, '2027-03-12', true)).ok).toBe(false);
        expect((await gastos.descartarVencimiento(id, '2027-02-10', 'No corresponde')).ok).toBe(false);

        // La segunda se paga en otro mes y sigue siendo la segunda. Anularla la deja pendiente con su número.
        el('2027-04-02');
        expect(await pagar(id, '2027-03-10', { monto: '33,33' })).toEqual({ ok: true });
        const [pagada] = await gastosDe(id);
        expect(pagada).toMatchObject({ numero_cuota: 2, fecha: '2027-04-02' });
        expect(await fijo(id)).toMatchObject({ cuotasPagadas: 1, cuotasAnuladas: 0 });
        await gastos.anularGasto(pagada.id, 'Rebotó');
        expect(await fijo(id)).toMatchObject({ cuotasPagadas: 0, cuotasAnuladas: 0 });
        expect(await pendientes('2027-03-31')).toEqual([[1, 33.34], [2, 33.33]]);

        for (const vencimiento of ['2027-02-10', '2027-03-10', '2027-04-10']) await pagar(id, vencimiento, { monto: '33,33' });
        el('2027-08-01');
        await cron();
        expect((await gastosDe(id)).map((g) => g.numero_cuota).sort()).toEqual([1, 2, 3]);
        expect(await pendientes('2028-12-31')).toEqual([]);
    });

    // ─── Avisos ─────────────────────────────────────────────────────────────

    it('un cobro vencido se actualiza con un cobro parcial, desaparece al completarlo y vuelve al anularlo', async () => {
        el('2027-03-12');
        const { rows: [cliente] } = await pool.query(
            `INSERT INTO clientes (nombre, color) VALUES ($1, '#000000') RETURNING id`, [`Prueba ${randomUUID()}`]
        );
        clientes.push(cliente.id);
        await servicios.crearServicio({
            clienteId: cliente.id, tipo: 'SEO', precio: 1000, moneda: 'ARS', frecuencia: 'MENSUAL',
            fechaInicio: dia('2027-02-10'), venceFinDeMes: false, fechaFin: null,
        });
        await servicios.renovarServiciosVencidos();
        const { rows: [{ id: servicioId }] } = await pool.query('SELECT id FROM servicios WHERE cliente_id = $1', [cliente.id]);
        const cobrar = (montoPagado: number) =>
            crearPago({
                clienteId: cliente.id, servicioId, fecha: new Date(), montoPagado, monedaPago: 'ARS',
                metodoPago: 'TRANSFERENCIA',
            });
        const aviso = async () => (await getAvisos()).pendientes.find((a) => a.clave === `cobro:${cliente.id}`);

        expect(await aviso()).toMatchObject({
            totales: [{ moneda: 'ARS', monto: 2000 }], servicios: [{ cargos: [{ saldo: 1000 }, { saldo: 1000 }] }],
        });
        expect((await cobrar(1300)).ok).toBe(true);
        expect(await aviso()).toMatchObject({ totales: [{ monto: 700 }], servicios: [{ pendiente: 700, cargos: [{ saldo: 700 }] }] });
        expect((await cobrar(700)).ok).toBe(true);
        expect(await aviso()).toBeUndefined();

        const { rows: [pago] } = await pool.query('SELECT id FROM pagos WHERE servicio_id = $1 AND monto = 700', [servicioId]);
        expect((await anularPago(pago.id, 'Rebotó')).ok).toBe(true);
        expect(await aviso()).toMatchObject({ totales: [{ monto: 700 }] });
        const { rows: [anulado] } = await pool.query(
            `SELECT id FROM registros_anulados WHERE registro_id = $1 AND restaurado_at IS NULL`, [pago.id]
        );
        expect((await restaurarPago(anulado.id)).ok).toBe(true);
        expect(await aviso()).toBeUndefined();
    });

    it('ARQ suma pesos y USDC: el aviso se va al cargar cualquiera, cambia con el dólar y coincide con Balance Mensual', async () => {
        el('2027-03-10');
        // Débitos que otras pruebas dejaron en el clon después de esta fecha.
        await pool.query("DELETE FROM gastos WHERE origen_fondos = 'ARQ' AND fecha > '2027-03-10'");
        const id = await crear(base('2027-02-14', { moneda: 'USD', monto: '50000', origenFondos: 'ARQ', modalidadPago: 'AUTOMATICO' }));
        await cron();
        const aviso = async () => (await getAvisos()).pendientes.find((a) => a.clave === 'saldo:ARQ');
        const cargar = async (moneda: 'ARS' | 'USDC', monto: string) => {
            const operacionId = randomUUID();
            movimientos.push(operacionId);
            expect(await registrarMovimientoCuenta({
                operacionId, tipo: 'INGRESO', cuenta: 'ARQ', moneda, monto, fecha: dia('2027-03-10'), descripcion: 'Prueba',
            })).toEqual({ ok: true });
        };

        // Lo que informa Avisos es lo mismo que muestra Balance Mensual.
        const primero = await aviso();
        expect(primero).toMatchObject({
            tipo: 'SALDO', moneda: 'USD',
            situacion: {
                saldo: redondearCapacidad(capacidadArqUsd(await getSaldoArq(), 1500)!),
                arq: { ...(await getSaldoArq()), cotizacion: { venta: 1500 } },
            },
        });
        await sincronizarAvisos();

        const antes = await getSaldoArq();
        await cargar('ARS', '90000000'); // US$ 60.000 a 1.500
        expect(await aviso()).toBeUndefined();
        expect(await getSaldoArq()).toEqual({ ...antes, ars: antes.ars + 90000000 }); // nada se convierte
        await sincronizarAvisos();
        expect((await pool.query("SELECT resuelto_at IS NOT NULL AS r FROM avisos WHERE clave = 'saldo:ARQ'")).rows)
            .toEqual([{ r: true }]);

        cripto.venta = 3000; // ahora los mismos pesos son US$ 30.000
        expect(await aviso()).toBeDefined();
        await cargar('USDC', '40000');
        expect(await aviso()).toBeUndefined();

        // Lo cargado con fecha futura: la tarjeta ya lo incluye, Avisos espera a su fecha.
        const futuro = randomUUID();
        movimientos.push(futuro);
        const [tarjeta, capacidad] = [await getSaldoArq(), (await aviso())?.tipo];
        await registrarMovimientoCuenta({
            operacionId: futuro, tipo: 'RETIRO', cuenta: 'ARQ', moneda: 'ARS', monto: '1', fecha: dia('2027-03-20'), descripcion: 'Prueba',
        });
        expect(await getSaldoArq()).toEqual({ ...tarjeta, ars: tarjeta.ars - 1 });
        expect((await aviso())?.tipo).toBe(capacidad);

        // Los movimientos por día suman lo mismo que las tarjetas.
        const suma = (dias: { moneda: string; total: number | null }[] | null, moneda: string) =>
            (dias ?? []).filter((d) => d.moneda === moneda).reduce((t, d) => t + (d.total ?? 0), 0);
        const arq = await getMovimientosPorDia('ARQ');
        const saldo = await getSaldoArq();
        expect(suma(arq, 'ARS')).toBeCloseTo(saldo.ars, 2);
        expect(suma(arq, 'USDC')).toBeCloseTo(saldo.usdc, 6);
        expect(suma(await getMovimientosPorDia('CUENTA'), 'ARS')).toBeCloseTo(await cuenta(), 2);
        expect(suma(await getMovimientosPorDia('CAJA_AHORRO'), 'ARS')).toBeCloseTo((await getCajaDeAhorro())!.total, 2);
        expect((await fijo(id)).vencimientos).toEqual([]);
    });

    it('el historial guarda cada cambio una sola vez, reabre un episodio nuevo y respeta los permisos', async () => {
        el('2027-03-12');
        const id = await crear(base('2027-02-10'));
        const clave = `pago:${id}:2027-03-10`;
        await Promise.all([sincronizarAvisos(), sincronizarAvisos(), sincronizarAvisos()]);
        expect(await sincronizarAvisos()).toEqual({ abiertos: 0, actualizados: 0, resueltos: 0 });

        const bot = { nombre: 'bot', permisos: ['avisos:leer'] as const };
        const conImportes = { nombre: 'bot', permisos: ['avisos:leer', 'avisos:importes'] as const };
        const eventos = async (c: Parameters<typeof leerEventosDeAvisos>[0] = conImportes) =>
            (await leerEventosDeAvisos(c, '0', 200)).filter((e) => e.clave === clave);

        await cron(); // crearlo en la base no es un aviso nuevo
        await sincronizarAvisos();
        expect((await eventos()).map((e) => e.tipo)).toEqual(['ABIERTO']);

        await pagar(id, '2027-03-10');
        await sincronizarAvisos();
        await gastos.anularGasto((await gastosDe(id))[0].id, 'No se pagó');
        await sincronizarAvisos();
        expect((await eventos()).map((e) => e.tipo)).toEqual(['ABIERTO', 'RESUELTO', 'ABIERTO']);
        expect((await pool.query('SELECT resuelto_at IS NULL AS abierto FROM avisos WHERE clave = $1', [clave])).rows
            .filter((a) => a.abierto)).toHaveLength(1);
        expect((await getAvisosResueltos()).some((a) => a.detalle.includes('10/3/2027'))).toBe(true);

        // Permisos: sin el de importes no se ven montos, y sin el de lectura, nada.
        expect((await eventos(bot)).every((e) => e.detalle === null)).toBe(true);
        expect((await eventos()).every((e) => e.detalle !== null)).toBe(true);
        expect((await consultarAvisos(bot)).find((a) => a.clave === clave)).toMatchObject({ detalle: null });
        const sinPermisos = { nombre: 'nadie', permisos: [] };
        await expect(consultarAvisos(sinPermisos)).rejects.toThrow('permiso');
        await expect(leerEventosDeAvisos(sinPermisos)).rejects.toThrow('permiso');
        // Y lo que se lee dentro de la transacción es lo mismo que ve la pantalla.
        expect((await leerAvisos(pool, await getCotizacionCriptoDelRequest())).pendientes).toEqual((await getAvisos()).pendientes);
    });

    it('si falla una lectura, no cierra ningún aviso', async () => {
        el('2027-03-12');
        const id = await crear(base('2027-02-10'));
        await sincronizarAvisos();
        const abiertos = async () =>
            (await pool.query('SELECT clave FROM avisos WHERE resuelto_at IS NULL ORDER BY clave')).rows;
        const antes = await abiertos();
        expect(antes).toContainEqual({ clave: `pago:${id}:2027-03-10` });

        await pool.query('ALTER TABLE transferencias_cuenta RENAME TO transferencias_rota');
        try {
            await expect(sincronizarAvisos()).rejects.toThrow();
        } finally {
            await pool.query('ALTER TABLE transferencias_rota RENAME TO transferencias_cuenta');
        }
        expect(await abiertos()).toEqual(antes);
    });

    // ─── Gestión General ────────────────────────────────────────────────────

    it('un vencimiento sin pagar no es un gasto; pagado, cuenta una vez y no como automático', async () => {
        el('2027-03-20');
        const id = await crear(base('2027-02-10', { fechaFin: '2027-03-31' }));
        await cron();
        const marzo = async () => {
            const d = await getDatosGestion();
            return { ...resumir(d.movimientos, periodoDe('2027-03', 1, d.hoy), primerosDias(d.movimientos)), sinPagar: d.gastosSinPagar.ARS };
        };
        const antes = await marzo();
        await pagar(id, '2027-03-10');
        const despues = await marzo();
        expect(despues.gastos!.ars).toBeCloseTo(antes.gastos!.ars + 1000, 2);
        expect(despues.automaticos).toEqual(antes.automaticos);
        expect(despues.sinPagar).toBe(antes.sinPagar - 1000);
        expect(despues.resultado).toBeCloseTo(antes.resultado! - 1000, 2);
        expect(despues.devoluciones).toEqual(antes.devoluciones);
    });

    it('las transferencias y los movimientos manuales no cambian ningún resultado', async () => {
        el('2027-03-20');
        const antes = (await getDatosGestion()).movimientos;
        const operacionId = randomUUID();
        movimientos.push(operacionId);
        await registrarMovimientoCuenta({
            operacionId, tipo: 'INGRESO', cuenta: 'CUENTA', moneda: 'ARS', monto: '5000', fecha: dia('2027-03-20'), descripcion: 'Prueba',
        });
        const transferencia = randomUUID();
        await registrarMovimientoCuenta({
            operacionId: transferencia, tipo: 'TRANSFERENCIA', cuenta: 'CUENTA', destino: 'ARQ', moneda: 'ARS',
            monto: '3000', fecha: dia('2027-03-20'), descripcion: 'Prueba',
        });
        expect((await getDatosGestion()).movimientos).toEqual(antes);
        await pool.query('DELETE FROM transferencias_cuenta WHERE id = $1', [transferencia]);
    });
});
