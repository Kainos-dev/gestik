import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Sólo contra un clon local aislado llamado gestik_extra (con todas las migraciones).
const url = process.env.GESTIK_DB_EXTRA_PRUEBAS;
if (url) {
    const destino = new URL(url);
    if (destino.hostname !== 'localhost' || destino.pathname !== '/gestik_extra') {
        throw new Error('Usá una base local aislada llamada gestik_extra.');
    }
}

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

describe.skipIf(!url)('Ingresos extraordinarios, clientes eliminados y conversión en PostgreSQL local', async () => {
    process.env.DATABASE_URL = url;
    const { pool } = await import('@/lib/db');
    const ie = await import('@/features/ingresos-extraordinarios/actions');
    const { getIngresosExtraordinarios } = await import('@/features/ingresos-extraordinarios/queries');
    const { convertirServicioEnIngreso, previsualizarConversion } = await import('@/features/ingresos-extraordinarios/conversion-actions');
    const { cuotasExtraordinariasDelMes } = await import('@/features/ingresos-extraordinarios/proyeccion');
    const clientesActions = await import('@/features/clients/actions-eliminacion');
    const { getClientes } = await import('@/features/clients/queries');
    const servicios = await import('@/features/services/actions');
    const { crearPago } = await import('@/features/pagos/actions');
    const { getDisponibleEnCuenta, getEfectivo, getCajaDeAhorro, getSaldoArq } = await import('@/features/balance-mensual/queries');
    const { registrarMovimientoCuenta } = await import('@/features/balance-mensual/actions');
    const { getAvisos } = await import('@/features/avisos/queries');

    const dia = (f: string) => new Date(`${f}T00:00:00Z`);
    const el = (f: string) => vi.setSystemTime(new Date(`${f}T15:00:00Z`));
    const ingresos: string[] = [];
    const clientes: string[] = [];
    const movimientos: string[] = [];

    beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
    afterEach(async () => {
        vi.useRealTimers();
        await pool.query(`DELETE FROM registros_anulados WHERE datos->>'ingreso_id' = ANY($1) OR datos->>'cliente_id' = ANY($2)`, [ingresos, clientes]);
        await pool.query('DELETE FROM conversiones_servicio WHERE ingreso_id = ANY($1)', [ingresos]);
        await pool.query('DELETE FROM ingresos_extraordinarios_cobros WHERE ingreso_id = ANY($1)', [ingresos]);
        await pool.query('DELETE FROM ingresos_extraordinarios_cuotas WHERE ingreso_id = ANY($1)', [ingresos]);
        await pool.query(`DELETE FROM historial_ediciones WHERE registro_id = ANY($1)`, [ingresos]);
        await pool.query('DELETE FROM ingresos_extraordinarios WHERE id = ANY($1)', [ingresos]);
        await pool.query('DELETE FROM clientes_eliminados WHERE cliente_id = ANY($1)', [clientes]);
        await pool.query('DELETE FROM registros_anulados WHERE cliente_eliminado_id IS NOT NULL AND datos->>\'cliente_id\' = ANY($1)', [clientes]);
        for (const tabla of ['pagos', 'cargos', 'servicios']) await pool.query(`DELETE FROM ${tabla} WHERE cliente_id = ANY($1)`, [clientes]);
        await pool.query('DELETE FROM clientes WHERE id = ANY($1)', [clientes]);
        await pool.query('DELETE FROM movimientos_cuenta WHERE id = ANY($1)', [movimientos]);
        await pool.query('DELETE FROM avisos_eventos');
        await pool.query('DELETE FROM avisos');
        ingresos.length = clientes.length = movimientos.length = 0;
    });
    afterAll(() => pool.end());

    const base = (cambios: object = {}) => ({
        persona: `Persona ${randomUUID().slice(0, 8)}`, concepto: 'Concepto', categoria: 'OTROS' as const,
        montoTotal: '1200', moneda: 'ARS' as const, modalidad: 'CUOTAS' as const, cuotas: 12, fechaPrimeraCuota: '2027-03-10',
        ...cambios,
    });
    async function crear(cambios: object = {}) {
        const r = await ie.crearIngresoExtraordinario(base(cambios));
        expect(r.ok).toBe(true);
        const id = (r as { id: string }).id;
        ingresos.push(id);
        return id;
    }
    const leer = async (id: string) => (await getIngresosExtraordinarios()).find((i) => i.id === id)!;
    const cobrar = (ingresoId: string, monto: string, fecha: string, cuentaDestino: 'CUENTA' | 'AHORRO' | 'CAJA_AHORRO' | 'ARQ' = 'AHORRO') =>
        ie.registrarCobroExtraordinario({ ingresoId, monto, fecha, cuentaDestino });
    const ahorro = async () => (await getCajaDeAhorro())!.total;
    const mp = async () => (await getDisponibleEnCuenta())!.total;
    const efectivo = async () => (await getEfectivo())!.total;
    const cliente = async () => {
        const { rows: [c] } = await pool.query(`INSERT INTO clientes (nombre, color) VALUES ($1, '#000000') RETURNING id`, [`Prueba ${randomUUID()}`]);
        clientes.push(c.id);
        return c.id as string;
    };

    it('crear un ingreso nunca acredita dinero; sin vencimiento admite cobros parciales, no vence y no se proyecta', async () => {
        el('2027-03-01');
        const antes = await ahorro();
        const id = await crear({ modalidad: 'SIN_VENCIMIENTO', montoTotal: '500', cuotas: undefined, fechaPrimeraCuota: undefined });
        expect(await ahorro()).toBe(antes);
        el('2027-09-01');
        expect((await cobrar(id, '200', '2027-09-01')).ok).toBe(true);
        expect(await ahorro()).toBe(antes + 200);
        const i = await leer(id);
        expect(i).toMatchObject({ cobrado: 200, restante: 300, estado: 'PARCIAL', cuotas: [] });
        // Nunca vencido ni en Avisos ni en las proyecciones.
        expect((await getAvisos()).pendientes.some((a) => a.tipo === 'EXTRAORDINARIO' && a.ingreso.id === id)).toBe(false);
        expect(cuotasExtraordinariasDelMes([i], dia('2027-09-01'))).toEqual([]);
        // No se cobra de más ni con fecha futura.
        expect((await cobrar(id, '301', '2027-09-01')).ok).toBe(false);
        expect((await cobrar(id, '10', '2027-10-01')).ok).toBe(false);
        expect((await cobrar(id, '300', '2027-09-01')).ok).toBe(true);
        expect((await leer(id)).estado).toBe('SALDADO');
    });

    it('venta en 12 cuotas: cascada de cobros, aviso a 5 días, vencida y anulación que revierte la cuenta', async () => {
        el('2027-03-01');
        const id = await crear();
        let i = await leer(id);
        expect(i.cuotas).toHaveLength(12);
        expect(i.cuotas.every((c) => c.monto === 100)).toBe(true);
        expect(cuotasExtraordinariasDelMes([i], dia('2027-03-20')).map((c) => c.monto)).toEqual([100]);

        const antes = await mp();
        expect((await cobrar(id, '250', '2027-03-01', 'CUENTA')).ok).toBe(true);
        expect(await mp()).toBe(antes + 250);
        i = await leer(id);
        expect(i.cuotas.slice(0, 3).map((c) => c.cubierto)).toEqual([100, 100, 50]);

        // Cuota 3 (10/05) con saldo: aviso 5 días antes, y vencido después, mientras quede saldo.
        el('2027-05-06');
        const av = () => getAvisos().then((a) => a.pendientes.find((x) => x.tipo === 'EXTRAORDINARIO' && x.ingreso.id === id));
        expect(await av()).toMatchObject({ total: 50 });
        el('2027-06-01');
        expect((await av())!.nivel).toBe('URGENTE');
        expect((await leer(id)).estado).toBe('VENCIDO');

        const cobro = (await leer(id)).cobros[0];
        expect((await ie.anularIngresoExtraordinario(id, 'Prueba')).ok).toBe(false); // con cobros activos
        expect((await ie.anularCobroExtraordinario(cobro.id, 'Error de carga')).ok).toBe(true);
        expect(await mp()).toBe(antes);
        expect((await leer(id)).cobrado).toBe(0);
    });

    it('conversión: los saldos no cambian, no se cuenta dos veces, el cron no duplica y el cliente se puede eliminar', async () => {
        el('2027-03-12');
        const c = await cliente();
        await servicios.crearServicio({
            clienteId: c, tipo: 'OTRO', nombrePersonalizado: 'Computadora', precio: 1000, moneda: 'ARS', frecuencia: 'MENSUAL',
            fechaInicio: dia('2027-01-10'), venceFinDeMes: false, fechaFin: null,
        } as never);
        await servicios.renovarServiciosVencidos();
        const { rows: [{ id: servicioId }] } = await pool.query('SELECT id FROM servicios WHERE cliente_id = $1', [c]);
        const { rows: cargos } = await pool.query('SELECT 1 FROM cargos WHERE servicio_id = $1 AND retirado_at IS NULL', [servicioId]);
        expect(cargos.length).toBeGreaterThanOrEqual(3);
        expect((await crearPago({
            clienteId: c, servicioId, fecha: dia('2027-02-11'), montoPagado: 1500, monedaPago: 'ARS', metodoPago: 'EFECTIVO', cuentaDestino: 'CAJA_AHORRO',
        } as never)).ok).toBe(true);

        const saldos = async () => [await mp(), await efectivo(), await ahorro(), (await getSaldoArq()).ars];
        const antes = await saldos();
        const datos = {
            servicioId, modalidad: 'CUOTAS', categoria: 'VENTA_EQUIPAMIENTO', persona: 'Comprador', concepto: 'Computadora',
            montoRestante: '2000', cuotasRestantes: '2', fechaPrimeraCuota: '2027-06-10',
        } as const;
        const previa = await previsualizarConversion(datos);
        expect(previa.ok && previa.plan.cobrado).toBe(1500);
        expect(await saldos()).toEqual(antes); // la vista previa no toca nada

        const r = await convertirServicioEnIngreso(datos);
        expect(r.ok).toBe(true);
        ingresos.push((r as { ingresoId: string }).ingresoId);
        expect(await saldos()).toEqual(antes);
        expect((await convertirServicioEnIngreso(datos)).ok).toBe(false);

        const i = await leer((r as { ingresoId: string }).ingresoId);
        expect(i.cobrado).toBe(1500);
        expect(i.cobros[0]).toMatchObject({ cuentaDestino: 'CAJA_AHORRO', fecha: '2027-02-11' });
        expect((await pool.query('SELECT 1 FROM pagos WHERE servicio_id = $1', [servicioId])).rowCount).toBe(0);

        // El cron ya no genera cargos para el servicio convertido.
        el('2027-08-20');
        const n = (await pool.query('SELECT count(*)::int AS n FROM cargos WHERE servicio_id = $1', [servicioId])).rows[0].n;
        await servicios.renovarServiciosVencidos();
        expect((await pool.query('SELECT count(*)::int AS n FROM cargos WHERE servicio_id = $1', [servicioId])).rows[0].n).toBe(n);

        // Eliminar al cliente original no afecta al ingreso ni a los saldos.
        el('2027-03-12');
        expect((await clientesActions.eliminarCliente(c, 'ya es un ingreso extraordinario', false)).ok).toBe(true);
        expect(await saldos()).toEqual(antes);
        expect((await leer(i.id)).cobrado).toBe(1500);
    });

    it('eliminar un cliente exige segunda confirmación si cobró, revierte las cuentas y se restaura idéntico', async () => {
        el('2027-03-12');
        const c = await cliente();
        const otro = await cliente();
        for (const cl of [c, otro]) {
            await servicios.crearServicio({
                clienteId: cl, tipo: 'SEO', precio: 1000, moneda: 'ARS', frecuencia: 'MENSUAL',
                fechaInicio: dia('2027-02-10'), venceFinDeMes: false, fechaFin: null,
            } as never);
        }
        await servicios.renovarServiciosVencidos();
        const idServicio = async (cl: string) => (await pool.query('SELECT id FROM servicios WHERE cliente_id = $1', [cl])).rows[0].id;
        for (const [cl, cuenta, monto] of [[c, 'AHORRO', 700], [otro, 'AHORRO', 300]] as const) {
            expect((await crearPago({
                clienteId: cl, servicioId: await idServicio(cl), fecha: dia('2027-03-05'), montoPagado: monto, monedaPago: 'ARS', metodoPago: 'TRANSFERENCIA', cuentaDestino: cuenta,
            } as never)).ok).toBe(true);
        }
        const antes = await ahorro();
        const cargosAntes = (await pool.query('SELECT count(*)::int AS n FROM cargos WHERE retirado_at IS NULL AND cliente_id = $1', [c])).rows[0].n;

        const resumen = await clientesActions.obtenerResumenEliminacion(c);
        expect(resumen!.cobros.cantidad).toBe(1);
        expect((await clientesActions.eliminarCliente(c, '', false)).ok).toBe(false); // falta la segunda confirmación
        expect(await ahorro()).toBe(antes);

        expect((await clientesActions.eliminarCliente(c, 'prueba', true)).ok).toBe(true);
        expect(await ahorro()).toBe(antes - 700); // sólo se descuenta lo suyo
        expect((await getClientes()).some((x) => x.id === c)).toBe(false);
        expect((await getClientes()).some((x) => x.id === otro)).toBe(true);
        expect((await getAvisos()).pendientes.some((a) => a.tipo === 'COBRO' && 'clienteId' in a && a.clienteId === c)).toBe(false);
        const cargosCron = (await pool.query('SELECT count(*)::int AS n FROM cargos WHERE cliente_id = $1', [c])).rows[0].n;
        el('2027-08-20');
        await servicios.renovarServiciosVencidos();
        expect((await pool.query('SELECT count(*)::int AS n FROM cargos WHERE cliente_id = $1', [c])).rows[0].n).toBe(cargosCron);
        expect((await clientesActions.eliminarCliente(c, '', true)).ok).toBe(false); // ya eliminado

        el('2027-03-12');
        expect((await clientesActions.restaurarCliente(c)).ok).toBe(true);
        expect(await ahorro()).toBe(antes);
        expect((await pool.query('SELECT count(*)::int AS n FROM cargos WHERE retirado_at IS NULL AND cliente_id = $1 AND created_at < now() + interval \'1 day\'', [c])).rows[0].n).toBeGreaterThanOrEqual(cargosAntes);
        expect((await getClientes()).some((x) => x.id === c)).toBe(true);
        expect((await clientesActions.restaurarCliente(c)).ok).toBe(false);
    });

    it('Caja de Ahorro es independiente de Efectivo; una transferencia no es ingreso y no cambia el total', async () => {
        el('2027-03-12');
        const [a0, e0, m0] = [await ahorro(), await efectivo(), await mp()];
        const operacionId = randomUUID();
        movimientos.push(operacionId);
        await registrarMovimientoCuenta({
            operacionId, tipo: 'INGRESO', cuenta: 'AHORRO', moneda: 'ARS', monto: '1000', fecha: dia('2027-03-10'), descripcion: 'Prueba',
        } as never);
        expect([await ahorro(), await efectivo(), await mp()]).toEqual([a0 + 1000, e0, m0]);
        const t = randomUUID();
        await registrarMovimientoCuenta({
            operacionId: t, tipo: 'TRANSFERENCIA', cuenta: 'AHORRO', destino: 'CUENTA', moneda: 'ARS', monto: '400', fecha: dia('2027-03-11'), descripcion: 'Prueba',
        } as never);
        expect([await ahorro(), await mp(), await efectivo()]).toEqual([a0 + 600, m0 + 400, e0]);
        expect((await ahorro()) + (await mp()) + (await efectivo())).toBe(a0 + 1000 + e0 + m0);
        await pool.query('DELETE FROM transferencias_cuenta WHERE id = $1', [t]);
    });
});
