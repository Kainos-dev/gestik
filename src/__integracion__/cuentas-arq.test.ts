import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it, vi } from 'vitest';

const url = process.env.GESTIK_DB_CUENTAS_PRUEBAS;
if (url) {
    const destino = new URL(url);
    if (destino.hostname !== 'localhost' || destino.pathname !== '/gestik_cuentas_test') {
        throw new Error('Usá una base local aislada llamada gestik_cuentas_test.');
    }
}

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

describe.skipIf(!url)('Cuentas de Gestik en PostgreSQL local', async () => {
    process.env.DATABASE_URL = url;
    const { pool } = await import('@/lib/db');
    const { registrarMovimientoCuenta } = await import('@/features/balance-mensual/actions');
    const { getDisponibleEnCuenta, getCajaDeAhorro, getSaldoArq, getMovimientosCuenta, getMovimientosArq, getMovimientosAhorro } =
        await import('@/features/balance-mensual/queries');
    const { crearGasto, editarGasto, anularGasto, restaurarGasto, crearGastoFijo, renovarGastosFijosVencidos } =
        await import('@/features/gastos/actions');
    const { getGastos, getGastosAnulados, getGastosFijos } = await import('@/features/gastos/queries');
    const { crearPago } = await import('@/features/pagos/actions');
    const { obtenerCotizacionCripto } = await import('@/lib/cotizacion-cripto');
    const { equivalenteEnPesos } = await import('@/features/gastos/services');

    afterAll(() => pool.end());
    const fecha = new Date();
    const saldos = async () => {
        const [mercadoPago, caja, arq] = await Promise.all([getDisponibleEnCuenta(), getCajaDeAhorro(), getSaldoArq()]);
        return { mercadoPago: mercadoPago!.total, caja: caja!.total, arq: arq.ars, usdc: arq.usdc };
    };

    it('asienta un solo traspaso con el mismo ID en ambos historiales y conserva el total', async () => {
        const inicial = await saldos();
        const operacionId = randomUUID();
        const datos = { tipo: 'TRANSFERENCIA', cuenta: 'CUENTA', destino: 'ARQ', monto: 100000, fecha, operacionId } as const;
        expect(await Promise.all([registrarMovimientoCuenta(datos), registrarMovimientoCuenta(datos)]))
            .toEqual([{ ok: true }, { ok: true }]);
        expect(await saldos()).toEqual({ ...inicial, mercadoPago: inicial.mercadoPago - 100000, arq: inicial.arq + 100000 });
        expect((await getMovimientosCuenta()).find((m) => m.id === operacionId))
            .toMatchObject({ tipo: 'TRANSFERENCIA', nombre: 'A ARQ', monto: -100000 });
        expect((await getMovimientosArq()).find((m) => m.id === operacionId))
            .toMatchObject({ tipo: 'TRANSFERENCIA', nombre: 'Desde Mercado Pago', monto: 100000 });

        const aCaja = randomUUID();
        expect(await registrarMovimientoCuenta({ ...datos, destino: 'CAJA_AHORRO', operacionId: aCaja, monto: 20000 }))
            .toEqual({ ok: true });
        const desdeArq = randomUUID();
        expect(await registrarMovimientoCuenta({ ...datos, cuenta: 'ARQ', destino: 'CAJA_AHORRO', operacionId: desdeArq, monto: 5000 }))
            .toEqual({ ok: true });
        expect((await getMovimientosAhorro()).find((m) => m.id === desdeArq))
            .toMatchObject({ tipo: 'TRANSFERENCIA', nombre: 'Desde ARQ', monto: 5000 });
        expect(await saldos()).toEqual({
            ...inicial, mercadoPago: inicial.mercadoPago - 120000, arq: inicial.arq + 95000, caja: inicial.caja + 25000,
        });
        expect((await registrarMovimientoCuenta({ ...datos, monto: 800 })).ok).toBe(false);
        expect((await registrarMovimientoCuenta({ ...datos, fecha: new Date('2000-01-01'), operacionId: randomUUID() })).ok)
            .toBe(false);
        await expect(registrarMovimientoCuenta({ ...datos, destino: 'CUENTA' })).rejects.toThrow();
        await expect(registrarMovimientoCuenta({ ...datos, moneda: 'USDC' })).rejects.toThrow();
    });

    it('muestra primero lo último registrado, no lo de fecha más nueva, sin cambiar los saldos', async () => {
        const manana = new Date(fecha.getTime() + 86_400_000);
        for (const cuenta of ['CUENTA', 'CAJA_AHORRO', 'ARQ'] as const) {
            const historial = { CUENTA: getMovimientosCuenta, CAJA_AHORRO: getMovimientosAhorro, ARQ: getMovimientosArq }[cuenta];
            const conFechaPosterior = randomUUID();
            const cargadoDespues = randomUUID();
            const inicial = await saldos();
            expect(await registrarMovimientoCuenta({ tipo: 'INGRESO', cuenta, monto: 700, fecha: manana, operacionId: conFechaPosterior }))
                .toEqual({ ok: true });
            expect(await registrarMovimientoCuenta({ tipo: 'INGRESO', cuenta, monto: 300, fecha, operacionId: cargadoDespues }))
                .toEqual({ ok: true });

            const movimientos = await historial();
            expect(movimientos.slice(0, 2).map((m) => [m.id, m.monto])).toEqual([[cargadoDespues, 300], [conFechaPosterior, 700]]);            expect(await historial()).toEqual(movimientos);
            const clave = { CUENTA: 'mercadoPago', CAJA_AHORRO: 'caja', ARQ: 'arq' }[cuenta];
            expect(await saldos()).toEqual({ ...inicial, [clave]: inicial[clave as keyof typeof inicial] + 1000 });
        }
    });

    it('aplica el ciclo de un gasto de $30.000 solamente a ARQ', async () => {
        const inicial = await saldos();
        const datos = { categoria: 'OTRO', descripcion: randomUUID(), monto: 30000, moneda: 'ARS', fecha, origenFondos: 'ARQ' } as const;
        await crearGasto(datos);
        const { id } = (await getGastos()).find((g) => g.descripcion === datos.descripcion)!;
        expect(await saldos()).toEqual({ ...inicial, arq: inicial.arq - 30000 });
        expect((await getMovimientosArq()).find((m) => m.id === id)).toMatchObject({ monto: -30000, monedaSaldo: 'ARS' });
        expect(await editarGasto(id, { ...datos, monto: 32000 })).toEqual({ ok: true });
        expect(await saldos()).toEqual({ ...inicial, arq: inicial.arq - 32000 });
        expect(await anularGasto(id, 'Prueba ARQ')).toEqual({ ok: true });
        expect(await saldos()).toEqual(inicial);
        expect((await getMovimientosArq()).some((m) => m.id === id)).toBe(false);

        const archivado = (await getGastosAnulados()).find((g) => g.id === id)!;
        expect(archivado).toMatchObject({ origenFondos: 'ARQ', moneda: 'ARS', monto: 32000 });
        expect(await restaurarGasto(archivado.registroAnuladoId)).toEqual({ ok: true });
        expect(await saldos()).toEqual({ ...inicial, arq: inicial.arq - 32000 });
        expect(await editarGasto(id, { ...datos, origenFondos: 'CUENTA' })).toEqual({ ok: true });
        expect(await saldos()).toEqual({ ...inicial, mercadoPago: inicial.mercadoPago - 30000 });
    });

    it('lleva USDC por separado, paga la cuota fija una vez y solo reestima su equivalente', async () => {
        await renovarGastosFijosVencidos(); // lo que ya estuviera vencido en la base no cuenta
        const inicial = await saldos();
        const depositoId = randomUUID();
        expect(await registrarMovimientoCuenta({
            tipo: 'INGRESO', cuenta: 'ARQ', moneda: 'USDC', monto: '85,123456', fecha, operacionId: depositoId,
        })).toEqual({ ok: true });
        expect(await registrarMovimientoCuenta({ tipo: 'RETIRO', cuenta: 'ARQ', moneda: 'USDC', monto: 5, fecha }))
            .toEqual({ ok: true });

        const nombre = randomUUID();
        // Empezó hace 30 días: hoy corresponde un pago. Dos corridas a la vez lo registran una sola vez.
        await crearGastoFijo({
            nombre, categoria: 'SOFTWARE', moneda: 'USD', monto: 10, frecuencia: 'MENSUAL_30_DIAS',
            fechaInicio: new Date(fecha.getTime() - 30 * 24 * 60 * 60 * 1000), origenFondos: 'ARQ',
        });
        const fijo = (await getGastosFijos()).find((g) => g.nombre === nombre)!;
        await Promise.all([renovarGastosFijosVencidos(), renovarGastosFijosVencidos()]);
        const cuotas = (await getGastos()).filter((g) => g.gastoFijoId === fijo.id);
        expect(cuotas).toHaveLength(1);
        expect((await getMovimientosArq()).find((m) => m.id === cuotas[0].id))
            .toMatchObject({ tipo: 'GASTO_FIJO', monedaSaldo: 'USDC', monto: -10 });
        const despues = await saldos();
        expect(despues.usdc - inicial.usdc).toBeCloseTo(70.123456, 6);
        expect({ ...despues, usdc: inicial.usdc }).toEqual(inicial);

        const historico = await getMovimientosArq();
        const { rows: [ultima] } = await pool.query('SELECT MAX(obtenida_at) AS fecha FROM cotizaciones_dolar_cripto');
        const desde = Math.max(Date.now(), ultima.fecha?.getTime() ?? 0);
        const cotizaciones = [];
        for (const [desplazamiento, precio] of [[31, 1200], [62, 1400]]) {
            const ahora = new Date(desde + desplazamiento * 60_000);
            const fetcher: typeof fetch = async () => Response.json({ casa: 'cripto', compra: precio - 10, venta: precio, fechaActualizacion: ahora.toISOString() });
            cotizaciones.push(await obtenerCotizacionCripto({ fetcher, ahora }));
        }
        expect(cotizaciones.map((cotizacion) => cotizacion?.venta)).toEqual([1200, 1400]);
        const estimados = cotizaciones.map((cotizacion) => equivalenteEnPesos(despues.usdc, 'USD', cotizacion?.venta ?? null));
        expect(estimados[1]).not.toBe(estimados[0]);
        expect(await saldos()).toEqual(despues);
        expect(await getMovimientosArq()).toEqual(historico);
    });

    it('acredita un cobro solamente en Mercado Pago y conserva el dólar blue del servicio', async () => {
        const inicial = await saldos();
        const clienteId = randomUUID();
        const servicioId = randomUUID();
        await pool.query('INSERT INTO clientes (id, nombre, color) VALUES ($1, $2, $3)', [clienteId, 'Cliente sintético', '#336699']);
        await pool.query(
            `INSERT INTO servicios (id, cliente_id, tipo, precio, moneda, frecuencia, fecha_inicio)
             VALUES ($1, $2, 'HOSTING', 200, 'USD', 'MENSUAL', $3)`,
            [servicioId, clienteId, fecha]
        );
        expect(await crearPago({ clienteId, servicioId, fecha, monedaPago: 'ARS', montoPagado: 120000, metodoPago: 'TRANSFERENCIA' }))
            .toMatchObject({ ok: true, montoAcreditado: 100, moneda: 'USD', tipoCambio: 1200 });
        expect(await saldos()).toEqual({ ...inicial, mercadoPago: inicial.mercadoPago + 120000 });
        expect((await getMovimientosCuenta()).some((m) => m.tipo === 'PAGO' && m.monto === 120000)).toBe(true);
        expect((await getMovimientosArq()).some((m) => m.tipo === 'PAGO')).toBe(false);
        expect((await getMovimientosAhorro()).some((m) => m.tipo === 'PAGO')).toBe(false);
    });
    it.each([
        { origenFondos: 'CUENTA', moneda: 'ARS', monedaPago: 'ARS', pagado: 1250, acreditado: 1250, saldo: 'mercadoPago', tc: null },
        { origenFondos: 'CAJA_AHORRO', moneda: 'USD', monedaPago: 'ARS', pagado: 12000, acreditado: 10, saldo: 'caja', tc: 1200 },
        { origenFondos: 'ARQ', moneda: 'ARS', monedaPago: 'ARS', pagado: 2300, acreditado: 2300, saldo: 'arq', tc: null },
        { origenFondos: 'ARQ', moneda: 'USD', monedaPago: 'USD', pagado: 25, acreditado: 25, saldo: 'usdc', tc: null },
    ] as const)('revierte y restaura una reposición de $origenFondos ($monedaPago → $moneda)', async ({
        origenFondos, moneda, monedaPago, pagado, acreditado, saldo, tc,
    }) => {
        const { anularReposicion, reponerDeuda, restaurarReposicion } = await import('@/features/deudas/actions');
        const { getDeudaById, getReposicionesByDeuda, getTotalReposicionesDeudaMes, getTotalesDeudas } =
            await import('@/features/deudas/queries');
        const { calcularEstadoDeuda } = await import('@/features/deudas/services');
        const { id: integrante } = (await pool.query("INSERT INTO integrantes (nombre) VALUES ('Prueba reposición') RETURNING id")).rows[0];
        const { id: deuda } = (await pool.query(
            "INSERT INTO deudas (integrante_id, descripcion, monto_total, moneda, fecha) VALUES ($1, 'Prueba reposición', $2, $3, $4) RETURNING id",
            [integrante, acreditado, moneda, fecha]
        )).rows[0];
        try {
            const inicial = await saldos();
            const pendiente = (await getTotalesDeudas()).find((d) => d.moneda === moneda)!.totalPendiente;
            const gestion = await getTotalReposicionesDeudaMes();
            expect(await reponerDeuda(deuda, { monedaPago, montoPagado: pagado, origenFondos, fecha }))
                .toEqual({ ok: true, montoAcreditado: acreditado, tipoCambio: tc });
            const [original] = await getReposicionesByDeuda(deuda);
            const descontado = { ...inicial, [saldo]: Number((inicial[saldo] - pagado).toFixed(6)) };
            expect(await saldos()).toEqual(descontado);
            expect(calcularEstadoDeuda(acreditado, (await getDeudaById(deuda))!.montoRepuesto)).toBe('SALDADA');
            expect((await getTotalesDeudas()).find((d) => d.moneda === moneda)!.totalPendiente).toBe(pendiente - acreditado);

            const intentos = await Promise.all([
                anularReposicion(deuda, original.id, 'Error de carga'),
                anularReposicion(deuda, original.id, 'Error de carga'),
            ]);
            expect(intentos.filter((r) => r.ok)).toHaveLength(1);
            expect(await saldos()).toEqual(inicial);
            expect(await getTotalReposicionesDeudaMes()).toEqual(gestion);
            expect((await getTotalesDeudas()).find((d) => d.moneda === moneda)!.totalPendiente).toBe(pendiente);
            expect(calcularEstadoDeuda(acreditado, (await getDeudaById(deuda))!.montoRepuesto)).toBe('ACTIVA');
            expect((await getReposicionesByDeuda(deuda))[0]).toMatchObject({
                ...original, anuladaAt: expect.any(Date), motivoAnulacion: 'Error de carga', anulacionReversible: true,
            });

            if (tc) await pool.query('UPDATE cotizaciones_dolar_blue SET venta = 2000 WHERE fecha = $1::date', [fecha]);
            try {
                const restauraciones = await Promise.all([
                    restaurarReposicion(deuda, original.id), restaurarReposicion(deuda, original.id),
                ]);
                expect(restauraciones.filter((r) => r.ok)).toHaveLength(1);
                expect(await saldos()).toEqual(descontado);
                expect(await getReposicionesByDeuda(deuda)).toEqual([original]);
            } finally {
                if (tc) await pool.query('UPDATE cotizaciones_dolar_blue SET venta = $1 WHERE fecha = $2::date', [tc, fecha]);
            }
        } finally {
            await pool.query('DELETE FROM deudas WHERE id = $1', [deuda]);
            await pool.query('DELETE FROM integrantes WHERE id = $1', [integrante]);
        }
    });

    it('protege reposiciones de correcciones y rechaza restaurar si otra reposición cubrió el saldo', async () => {
        const { anularReposicion, restaurarReposicion } = await import('@/features/deudas/actions');
        const { REPOSICIONES_DE_CONVERSION } = await import('@/features/deudas/services');
        const { id: integrante } = (await pool.query("INSERT INTO integrantes (nombre) VALUES ('Prueba corrección') RETURNING id")).rows[0];
        const { id: deuda } = (await pool.query(
            "INSERT INTO deudas (integrante_id, descripcion, monto_total, moneda, fecha) VALUES ($1, 'Prueba corrección', 100, 'ARS', $2) RETURNING id",
            [integrante, fecha]
        )).rows[0];
        const reposicion = randomUUID();

        try {
            expect(await anularReposicion(deuda, REPOSICIONES_DE_CONVERSION[0])).toMatchObject({ ok: false, error: expect.stringContaining('histórica') });
            await pool.query(
                "INSERT INTO reposiciones_deuda (id, deuda_id, monto, moneda_pago, monto_pagado, fecha, anulada_at) VALUES ($1, $2, 100, 'ARS', 100, $3, now())",
                [reposicion, deuda, fecha]
            );
            expect((await restaurarReposicion(deuda, reposicion)).ok).toBe(false);
            await pool.query('UPDATE reposiciones_deuda SET anulacion_reversible = true WHERE id = $1', [reposicion]);
            await pool.query(
                "INSERT INTO reposiciones_deuda (deuda_id, monto, moneda_pago, monto_pagado, fecha) VALUES ($1, 100, 'ARS', 100, $2)",
                [deuda, fecha]
            );
            expect((await restaurarReposicion(deuda, reposicion)).ok).toBe(false);
            await pool.query('UPDATE deudas SET eliminada_at = now() WHERE id = $1', [deuda]);
            expect(await restaurarReposicion(deuda, reposicion)).toMatchObject({ ok: false, error: expect.stringContaining('archivada') });
        } finally {
            await pool.query('DELETE FROM deudas WHERE id = $1', [deuda]);
            await pool.query('DELETE FROM integrantes WHERE id = $1', [integrante]);
        }
    });

});
