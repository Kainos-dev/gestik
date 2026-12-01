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
vi.mock('@/lib/cotizacion-cripto', async (original) => {
    const cotizacion = async () => ({
        venta: cripto.venta, actualizadaAt: new Date().toISOString(), desactualizada: false,
    });
    return {
        ...(await original<typeof import('@/lib/cotizacion-cripto')>()),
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
    const { getDisponibleEnCuenta, getCajaDeAhorro, getSaldoArq, getMovimientosArq, getMovimientosPorDia } =
        await import('@/features/balance-mensual/queries');
    const { registrarMovimientoCuenta } = await import('@/features/balance-mensual/actions');
    const { getAvisos, leerAvisos, getAvisosResueltos } = await import('@/features/avisos/queries');
    const { sincronizarAvisos, sincronizarSiCambio } = await import('@/features/avisos/sincronizar');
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
    const cotizaciones: string[] = [];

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
        await pool.query('DELETE FROM cotizaciones_dolar_cripto WHERE actualizada_at = ANY($1::timestamptz[])', [cotizaciones]);
        cotizaciones.length = 0;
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

    it('en dólares y sin USDC descuenta los pesos convertidos, y conserva la moneda del vencimiento', async () => {
        el('2027-03-20');
        await publicar(1500, '2027-03-20T12:00:00Z');
        await arqCon('2027-03-01', 100000, 0);
        const datos = base('2027-02-10', { moneda: 'USD', monto: '20', origenFondos: 'ARQ', fechaFin: '2027-03-31' });
        const id = await crear(datos);
        await cron();
        await gastos.editarGastoFijo(id, { ...datos, moneda: 'ARS', monto: '30000' });
        const antes = [await getSaldoArq(), await cuenta(), (await getCajaDeAhorro())!.total] as const;

        expect((await pagar(id, '2027-03-10', { monto: '20', origenFondos: 'CAJA_AHORRO' })).ok).toBe(false);
        expect(await pagar(id, '2027-03-10', { monto: '20', origenFondos: 'ARQ' })).toEqual({ ok: true });
        expect([await getSaldoArq(), await cuenta(), (await getCajaDeAhorro())!.total]).toEqual([
            { ars: 70000, usdc: 0 }, antes[1], antes[2],
        ]);

        // Corregir el gasto tampoco le cambia la moneda.
        const gasto = (await getGastos()).find((g) => g.gastoFijoId === id)!;
        expect(await gastos.editarGasto(gasto.id, {
            gastoFijoId: id, categoria: gasto.categoria, descripcion: gasto.descripcion, monto: 21, moneda: 'ARS',
            fecha: gasto.fecha, origenFondos: 'ARQ',
        })).toEqual({ ok: true });
        expect(await getSaldoArq()).toEqual({ ars: 68500, usdc: 0 });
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
            totales: [{ moneda: 'ARS', monto: 2000 }], servicios: [{ cobros: [{ saldo: 1000 }, { saldo: 1000 }] }],
        });
        expect((await cobrar(1300)).ok).toBe(true);
        expect(await aviso()).toMatchObject({ totales: [{ monto: 700 }], servicios: [{ sugerido: 700, cobros: [{ saldo: 700 }] }] });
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

    // Lo guardado de una obligación: si sigue abierta y cuántos eventos tuvo.
    const historialDe = async (parte: string) =>
        (await pool.query(
            `SELECT a.clave, a.resuelto_at IS NULL AS abierto, a.detalle,
                    (SELECT string_agg(e.tipo, ',' ORDER BY e.id) FROM avisos_eventos e WHERE e.aviso_id = a.id) AS eventos
             FROM avisos a WHERE a.clave LIKE '%' || $1 || '%' ORDER BY a.abierto_at, a.clave`,
            [parte]
        )).rows;

    it('un pago manual adelantado queda en Resueltos una sola vez, y al anularlo vuelve a Próximos', async () => {
        el('2027-03-12');
        const id = await crear(base('2027-03-10'));
        const pestana = async () => {
            const { pendientes, proximos } = await getAvisos();
            const es = (a: { clave: string }) => a.clave === `pago:${id}:2027-04-10`;
            return pendientes.some(es) ? 'PENDIENTES' : proximos.some(es) ? 'PRÓXIMOS' : null;
        };
        expect(await pestana()).toBe('PRÓXIMOS');
        await Promise.all([sincronizarAvisos(), sincronizarAvisos()]);
        await sincronizarAvisos();
        const clave = `proximo:pago:${id}:2027-04-10`;
        expect(await historialDe(id)).toMatchObject([{ clave, abierto: true, eventos: null }]);

        expect(await pagar(id, '2027-04-10')).toEqual({ ok: true });
        expect(await pestana()).toBeNull();
        for (let i = 0; i < 3; i++) await sincronizarAvisos();
        expect((await historialDe(clave))).toMatchObject([{ abierto: false, eventos: null }]);
        expect((await getAvisosResueltos()).filter((a) => a.detalle.includes('10/4/2027'))).toHaveLength(1);

        await gastos.anularGasto((await gastosDe(id))[0].id, 'No se pagó');
        expect(await pestana()).toBe('PRÓXIMOS');
        await sincronizarAvisos();
        expect((await historialDe(clave)).map((a) => a.abierto).sort()).toEqual([false, true]);
    });

    it('pasar a Pendientes no cuenta como resuelto, y al pagarlo queda un solo resuelto', async () => {
        el('2027-04-04');
        const id = await crear(base('2027-03-10'));
        await sincronizarAvisos();
        expect((await historialDe(id)).map((a) => a.clave)).toEqual([`proximo:pago:${id}:2027-04-10`]);

        el('2027-04-05', '02:59'); // todavía es el 4 en Argentina
        await sincronizarAvisos();
        expect((await getAvisos()).proximos.some((a) => a.clave === `pago:${id}:2027-04-10`)).toBe(true);
        el('2027-04-05', '03:00'); // ya es el 5: faltan 5 días
        expect(await avisosDe(id)).toHaveLength(1);
        for (let i = 0; i < 3; i++) await sincronizarAvisos();
        expect((await historialDe('2027-04-10')).filter((a) => a.clave.includes(id))).toMatchObject([
            { clave: `pago:${id}:2027-04-10`, abierto: true, eventos: 'ABIERTO' },
        ]);

        await pagar(id, '2027-04-10');
        for (let i = 0; i < 3; i++) await sincronizarAvisos();
        expect((await historialDe('2027-04-10')).filter((a) => a.clave.includes(id))).toMatchObject([
            { abierto: false, eventos: 'ABIERTO,RESUELTO' },
        ]);
    });

    it('si cambia de día mientras se paga, igual queda un solo resuelto', async () => {
        el('2027-04-04');
        const id = await crear(base('2027-03-10'));
        await sincronizarAvisos();
        el('2027-04-05'); // pasó a Pendientes y se paga antes de sincronizar
        await pagar(id, '2027-04-10');
        await sincronizarAvisos();
        await sincronizarAvisos();
        expect((await historialDe('2027-04-10')).filter((a) => a.clave.includes(id))).toMatchObject([{ abierto: false }]);
    });

    it('desactivar o cambiar la fecha de algo próximo no lo da por resuelto', async () => {
        el('2027-03-12');
        const datos = base('2027-03-10');
        const id = await crear(datos);
        await sincronizarAvisos();
        await gastos.editarGastoFijo(id, { ...datos, fechaInicio: dia('2027-03-11') });
        await sincronizarAvisos();
        expect((await historialDe(id)).map((a) => [a.clave, a.abierto])).toEqual([[`proximo:pago:${id}:2027-04-11`, true]]);
        await gastos.desactivarGastoFijo(id, '2027-03-12');
        await sincronizarAvisos();
        expect(await historialDe(id)).toEqual([]);
        expect((await getAvisos()).proximos.some((a) => a.clave.includes(id))).toBe(false);
    });

    it('cobro programado: pasa de Próximos a Pendientes, acepta parciales, se adelanta sin duplicar y no crea cargos', async () => {
        el('2027-03-12');
        const { rows: [cliente] } = await pool.query(
            `INSERT INTO clientes (nombre, color) VALUES ($1, '#000000') RETURNING id`, [`Prueba ${randomUUID()}`]
        );
        clientes.push(cliente.id);
        await servicios.crearServicio({
            clienteId: cliente.id, tipo: 'SEO', precio: 1000, moneda: 'ARS', frecuencia: 'MENSUAL',
            fechaInicio: dia('2027-03-10'), venceFinDeMes: false, fechaFin: null,
        });
        const { rows: [{ id: servicioId }] } = await pool.query('SELECT id FROM servicios WHERE cliente_id = $1', [cliente.id]);
        const cobrar = async (montoPagado: number) =>
            expect((await crearPago({
                clienteId: cliente.id, servicioId, fecha: new Date(), montoPagado, monedaPago: 'ARS', metodoPago: 'TRANSFERENCIA',
            })).ok).toBe(true);
        // [pendientes, próximos], cada uno como "vencimiento saldo".
        const ver = async () => {
            const { pendientes, proximos } = await getAvisos();
            return [pendientes, proximos].map((lista) =>
                lista.flatMap((a) =>
                    a.tipo === 'COBRO' && a.clienteId === cliente.id
                        ? a.servicios.flatMap((s) => s.cobros.map((c) => `${c.vencimiento} ${c.saldo}`))
                        : []
                )
            );
        };
        const cargos = async () => (await pool.query('SELECT count(*)::int AS n FROM cargos WHERE servicio_id = $1', [servicioId])).rows[0].n;

        expect(await ver()).toEqual([['2027-03-10 1000'], ['2027-04-10 1000']]);
        await sincronizarAvisos();
        await cobrar(1000);
        expect(await ver()).toEqual([[], ['2027-04-10 1000']]);
        await cobrar(300); // parte del de abril, por adelantado
        expect(await ver()).toEqual([[], ['2027-04-10 700']]);
        await sincronizarAvisos();

        el('2027-04-04', '15:00');
        expect(await ver()).toEqual([[], ['2027-04-10 700']]);
        el('2027-04-05', '03:00');
        expect(await ver()).toEqual([['2027-04-10 700'], ['2027-05-10 1000']]);
        await sincronizarAvisos();
        await cobrar(700);
        expect(await ver()).toEqual([[], ['2027-05-10 1000']]);
        await sincronizarAvisos();
        expect(await cargos()).toBe(1); // nada de esto crea cargos

        // El cron crea el de abril ya cubierto: no vuelve a aparecer.
        el('2027-04-10');
        await Promise.all([servicios.renovarServiciosVencidos(), servicios.renovarServiciosVencidos()]);
        expect(await cargos()).toBe(2);
        expect(await ver()).toEqual([[], ['2027-05-10 1000']]);

        // Mayo completo, desde Próximos: queda resuelto una vez. Anularlo lo devuelve.
        await cobrar(1000);
        const clave = `proximo:cobro:${servicioId}:2027-05-10`;
        for (let i = 0; i < 3; i++) await sincronizarAvisos();
        expect((await historialDe(clave)).map((a) => a.abierto)).toEqual([false]);
        expect((await historialDe(`cobro:${cliente.id}`)).every((a) => !a.abierto)).toBe(true);
        const { rows: [pago] } = await pool.query(
            'SELECT id FROM pagos WHERE servicio_id = $1 ORDER BY created_at DESC LIMIT 1', [servicioId]
        );
        expect((await anularPago(pago.id, 'Rebotó')).ok).toBe(true);
        expect(await ver()).toEqual([[], ['2027-05-10 1000']]);
    });

    it('entrar muchas veces no repite el historial ni mueve plata', async () => {
        el('2027-03-12');
        await crear(base('2027-03-10'));
        await sincronizarAvisos();
        const foto = async () =>
            (await pool.query(
                `SELECT (SELECT md5(string_agg(a::text, '|' ORDER BY id)) FROM avisos a) AS avisos,
                        (SELECT count(*) FROM avisos_eventos) AS eventos, (SELECT count(*) FROM gastos) AS gastos,
                        (SELECT count(*) FROM pagos) AS pagos, (SELECT count(*) FROM cargos) AS cargos,
                        (SELECT count(*) FROM vencimientos_gasto_fijo) AS vencimientos,
                        (SELECT count(*) FROM movimientos_cuenta) AS movimientos`
            )).rows[0];
        const antes = [await foto(), await cuenta()];
        for (let i = 0; i < 4; i++) await sincronizarSiCambio(await getAvisos());
        await Promise.all([sincronizarAvisos(), sincronizarAvisos(), sincronizarAvisos()]);
        expect([await foto(), await cuenta()]).toEqual(antes);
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

    // ─── Débitos en dólares de ARQ ──────────────────────────────────────────

    // Deja ARQ con esos saldos en la fecha simulada, sin lo que hayan dejado otras pruebas.
    async function arqCon(hoy: string, ars: number, usdc: number) {
        await pool.query("DELETE FROM gastos WHERE origen_fondos = 'ARQ'");
        await pool.query("UPDATE gastos_fijos SET proximo_vencimiento = '2040-01-01' WHERE origen_fondos = 'ARQ'");
        const actual = await getSaldoArq();
        for (const [moneda, diferencia] of [['ARS', ars - actual.ars], ['USDC', usdc - actual.usdc]] as const) {
            if (diferencia === 0) continue;
            const operacionId = randomUUID();
            movimientos.push(operacionId);
            await registrarMovimientoCuenta({
                operacionId, tipo: diferencia > 0 ? 'INGRESO' : 'RETIRO', cuenta: 'ARQ', moneda,
                monto: String(Math.abs(diferencia)).replace('.', ','), fecha: dia(hoy), descripcion: 'Prueba',
            });
        }
        expect(await getSaldoArq()).toEqual({ ars, usdc });
    }
    async function publicar(venta: number, cuando: string) {
        cotizaciones.push(cuando);
        await pool.query(
            `INSERT INTO cotizaciones_dolar_cripto (compra, venta, actualizada_at, obtenida_at) VALUES ($1, $1, $2, $2)`,
            [venta, cuando]
        );
    }
    const debito = (monto: string, cambios: object = {}) =>
        base('2027-02-10', { moneda: 'USD', monto, origenFondos: 'ARQ', modalidadPago: 'AUTOMATICO', fechaFin: '2027-03-31', ...cambios });
    const conversion = async (id: string) =>
        (await pool.query(
            `SELECT monto::float, moneda::text, arq_usdc::float AS usdc, arq_ars::float AS ars, arq_cotizacion::float AS cotizacion
             FROM gastos WHERE gasto_fijo_id = $1 ORDER BY gastos.fecha`, [id]
        )).rows;

    it.each([
        ['pesos y 0 USDC', 60000, 0, { usdc: 0, ars: 30000 }, { ars: 30000, usdc: 0 }],
        ['USDC y 0 pesos', 0, 25, null, { ars: 0, usdc: 5 }],
        ['pesos y USDC', 60000, 12.5, { usdc: 12.5, ars: 11250 }, { ars: 48750, usdc: 0 }],
    ])('débito de US$ 20 con %s: baja cada saldo una sola vez', async (_, ars, usdc, esperado, final) => {
        el('2027-03-10');
        await publicar(1500, '2027-03-10T12:00:00Z');
        await arqCon('2027-03-01', ars, usdc);
        const otras = [await cuenta(), (await getCajaDeAhorro())!.total];
        const manuales = async () => (await pool.query('SELECT count(*)::int AS n FROM movimientos_cuenta')).rows[0].n;
        const antes = await manuales();
        const id = await crear(debito('20'));
        await Promise.all([cron(), cron(), cron()]);
        await cron();

        expect(await conversion(id)).toEqual([
            { monto: 20, moneda: 'USD', usdc: null, ars: null, cotizacion: null, ...(esperado && { ...esperado, cotizacion: 1500 }) },
        ]);
        expect(await getSaldoArq()).toEqual(final);
        expect([await cuenta(), (await getCajaDeAhorro())!.total]).toEqual(otras);
        expect(await manuales()).toBe(antes); // no inventa compras de USDC
        // El historial muestra las mismas partes y los días suman lo mismo que la tarjeta.
        const filas = (await getMovimientosArq()).filter((m) => m.tipo === 'GASTO_FIJO');
        expect(filas.reduce((t, m) => t + (m.monedaSaldo === 'ARS' ? m.monto! : 0), 0)).toBe(final.ars - ars);
        expect(filas.reduce((t, m) => t + (m.monedaSaldo === 'USDC' ? m.monto! : 0), 0)).toBeCloseTo(final.usdc - usdc, 6);
        expect(filas.find((m) => m.monedaSaldo === 'ARS')?.conversionArq ?? null)
            .toEqual(esperado && { usd: 20 - esperado.usdc, cotizacion: 1500, programado: true });
        const dias = (await getMovimientosPorDia('ARQ'))!;
        expect(dias.filter((d) => d.moneda === 'ARS').reduce((t, d) => t + d.total!, 0)).toBeCloseTo(final.ars, 2);
    });

    it('débitos simultáneos no usan dos veces los mismos USDC', async () => {
        el('2027-03-10');
        await publicar(1500, '2027-03-10T12:00:00Z');
        await arqCon('2027-03-01', 90000, 25);
        const ids = [await crear(debito('20')), await crear(debito('14'))];
        await Promise.all([cron(), cron(), cron(), cron()]);
        const partes = (await Promise.all(ids.map(conversion))).flat();
        expect(partes).toHaveLength(2);
        // 25 USDC en total; los otros 9 dólares, de los pesos, en cualquier orden.
        expect(partes.reduce((t, p) => t + (p.ars ?? 0), 0)).toBe(13500);
        expect(await getSaldoArq()).toEqual({ ars: 76500, usdc: 0 });
    });

    it('manual y automático a la vez tampoco, y el manual no figura como programado', async () => {
        el('2027-03-10');
        await publicar(1500, '2027-03-10T12:00:00Z');
        await arqCon('2027-03-01', 90000, 25);
        const manual = await crear(debito('20', { modalidadPago: 'MANUAL' }));
        await crear(debito('14'));
        const pago = () => pagar(manual, '2027-03-10', { monto: '20', origenFondos: 'ARQ' });
        const [a, b] = await Promise.all([pago(), pago(), cron(), cron()]);
        expect([a, b].filter((r) => r.ok)).toHaveLength(1);
        expect(await getSaldoArq()).toEqual({ ars: 76500, usdc: 0 });
        for (const g of (await getGastos()).filter((x) => x.gastoFijoId === manual && x.conversionArq)) {
            expect(g.conversionArq!.programado).toBe(false);
        }
    });

    it('cada débito conserva su cotización aunque el dólar cambie, y nunca usa el blue', async () => {
        el('2027-03-10');
        await publicar(1500, '2027-03-10T12:00:00Z');
        await arqCon('2027-03-01', 100000, 0);
        const id = await crear(debito('20', { fechaFin: '2027-04-30' }));
        await cron();
        expect(await getSaldoArq()).toEqual({ ars: 70000, usdc: 0 });

        el('2027-04-10');
        await publicar(2000, '2027-04-10T12:00:00Z');
        expect(await getSaldoArq()).toEqual({ ars: 70000, usdc: 0 }); // el primero no se recalcula
        await cron();
        expect((await conversion(id)).map((c) => [c.cotizacion, c.ars])).toEqual([[1500, 30000], [2000, 40000]]);
        expect(await getSaldoArq()).toEqual({ ars: 30000, usdc: 0 });

        // Gestión General cuenta el gasto una vez, por los mismos pesos que bajaron.
        const d = await getDatosGestion();
        expect(d.movimientos.filter((m) => m.concepto === 'GASTO' && m.moneda === 'USD' && m.cotizacionArq)
            .map((m) => m.monto * m.tipoCambio!)).toEqual([30000, 40000]);
    });

    it('un débito atrasado usa la cotización de su día si existe', async () => {
        el('2027-03-20');
        await publicar(1500, '2027-03-10T12:00:00Z');
        await publicar(9999, '2027-03-11T03:00:00Z'); // 00:00 del 11 en Argentina
        await arqCon('2027-03-01', 100000, 0);
        const id = await crear(debito('20'));
        await cron();
        expect((await conversion(id))[0]).toMatchObject({ cotizacion: 1500 });
    });

    it('sin una cotización vigente no registra ni descuenta, avisa, y lo reintenta', async () => {
        el('2027-03-10');
        await arqCon('2027-03-01', 100000, 0);
        const id = await crear(debito('20'));
        const manual = await crear(debito('5', { modalidadPago: 'MANUAL' }));
        const fallo = await cron();
        expect(fallo.errores).toMatchObject([{ gastoFijoId: id, error: expect.stringContaining('cotización cripto') }]);
        expect(await conversion(id)).toEqual([]);
        expect((await fijo(id)).proximoVencimiento).toEqual(dia('2027-03-10'));
        expect(await pagar(manual, '2027-03-10', { monto: '5', origenFondos: 'ARQ' }))
            .toMatchObject({ ok: false, error: expect.stringContaining('cotización cripto') });
        expect(await estados(manual)).toEqual(['2027-03-10 PENDIENTE']);
        expect(await getSaldoArq()).toEqual({ ars: 100000, usdc: 0 });

        await publicar(1500, '2027-03-10T14:00:00Z');
        expect((await cron()).errores).toEqual([]);
        expect(await pagar(manual, '2027-03-10', { monto: '5', origenFondos: 'ARQ' })).toEqual({ ok: true });
        expect(await getSaldoArq()).toEqual({ ars: 62500, usdc: 0 });
    });

    it('si no alcanza, lo registra y Avisos lo sigue mostrando hasta cargar pesos o USDC', async () => {
        el('2027-03-10');
        await publicar(1500, '2027-03-10T12:00:00Z');
        await arqCon('2027-03-01', 15000, 4);
        await crear(debito('20'));
        const aviso = async () => (await getAvisos()).pendientes.find((a) => a.clave === 'saldo:ARQ');
        expect(await aviso()).toMatchObject({ situacion: { saldo: 14, faltante: 6, negativo: false } });
        await cron();
        expect(await getSaldoArq()).toEqual({ ars: -9000, usdc: 0 });
        expect(await aviso()).toMatchObject({ nivel: 'URGENTE', situacion: { saldo: -6, faltante: 6, negativo: true } });
        const operacionId = randomUUID();
        movimientos.push(operacionId);
        await registrarMovimientoCuenta({
            operacionId, tipo: 'INGRESO', cuenta: 'ARQ', moneda: 'ARS', monto: '9000', fecha: dia('2027-03-10'), descripcion: 'Prueba',
        });
        expect(await aviso()).toBeUndefined();
    });

    it('editar, anular y restaurar conservan la cotización y mueven cada saldo una vez', async () => {
        el('2027-03-10');
        await publicar(1500, '2027-03-10T12:00:00Z');
        await arqCon('2027-03-01', 100000, 8);
        const id = await crear(debito('20'));
        await cron();
        const [{ id: gastoId }] = await gastosDe(id);
        const inicial = { ars: 82000, usdc: 0 };
        expect(await getSaldoArq()).toEqual(inicial);
        await publicar(3000, '2027-03-10T13:00:00Z');

        await gastos.anularGasto(gastoId, 'No se debitó');
        expect(await getSaldoArq()).toEqual({ ars: 100000, usdc: 8 });
        await cron();
        expect(await gastosDe(id)).toEqual([]); // uno automático anulado no se repite
        const anulado = (await getGastosAnulados()).find((g) => g.id === gastoId)!;
        expect(anulado.conversionArq).toMatchObject({ usdc: 8, ars: 18000, cotizacion: 1500, programado: true });
        const restauraciones = await Promise.all([1, 2].map(() => gastos.restaurarGasto(anulado.registroAnuladoId)));
        expect(restauraciones.filter((r) => r.ok)).toHaveLength(1);
        expect(await getSaldoArq()).toEqual(inicial);

        const editar = (monto: number, origenFondos: 'ARQ' | 'CUENTA' = 'ARQ') =>
            gastos.editarGasto(gastoId, {
                gastoFijoId: id, categoria: 'OFICINA', descripcion: 'Prueba', monto, moneda: 'USD', fecha: dia('2027-03-10'), origenFondos,
            });
        expect(await editar(22)).toEqual({ ok: true }); // los 2 de más, de los pesos, a 1.500
        expect(await getSaldoArq()).toEqual({ ars: 79000, usdc: 0 });
        expect(await editar(6)).toEqual({ ok: true }); // ahora alcanza con los USDC
        expect(await getSaldoArq()).toEqual({ ars: 100000, usdc: 2 });
        expect(await conversion(id)).toMatchObject([{ monto: 6, ars: null, cotizacion: null }]);
    });

    it('pasar un gasto convertido a otra cuenta le saca la conversión', async () => {
        el('2027-03-10');
        await publicar(1500, '2027-03-10T12:00:00Z');
        await arqCon('2027-03-01', 100000, 0);
        const id = await crear(debito('20'));
        await cron();
        const [{ id: gastoId }] = await gastosDe(id);
        const antes = await cuenta();
        expect(await gastos.editarGasto(gastoId, {
            gastoFijoId: id, categoria: 'OFICINA', descripcion: 'Prueba', monto: 20, moneda: 'USD', fecha: dia('2027-03-10'), origenFondos: 'CUENTA',
        })).toEqual({ ok: true });
        expect(await getSaldoArq()).toEqual({ ars: 100000, usdc: 0 });
        expect(await cuenta()).toBeLessThan(antes);
        expect(await conversion(id)).toMatchObject([{ usdc: null, ars: null, cotizacion: null }]);
    });

    it('la base rechaza descontar pesos y USDC por el mismo importe', async () => {
        el('2027-03-10');
        await publicar(1500, '2027-03-10T12:00:00Z');
        await arqCon('2027-03-01', 100000, 0);
        const id = await crear(debito('20'));
        await cron();
        for (const cambio of [
            'arq_usdc = 20', 'arq_ars = 30001', 'arq_usdc = 5', 'arq_ars = NULL', 'arq_cotizacion_at = NULL',
            "origen_fondos = 'CUENTA'", 'origen_fondos = NULL', "moneda = 'ARS'", 'monto = 21',
        ]) {
            await expect(pool.query(`UPDATE gastos SET ${cambio} WHERE gasto_fijo_id = $1`, [id]), cambio)
                .rejects.toMatchObject({ code: '23514' });
        }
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
