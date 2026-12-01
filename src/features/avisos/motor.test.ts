import { describe, expect, it } from 'vitest';
import {
    capacidadArqUsd,
    pesosLibresArq,
    redondearCapacidad,
    repartirPagoArq,
    usdcDisponibles,
} from '@/features/balance-mensual/arq';
import type { DiaDeCuenta } from '@/features/balance-mensual/queries';
import type { Cargo } from '@/features/cargos/types';
import type { GastoFijo } from '@/features/gastos/types';
import { avisosDeCobros, avisosDeSaldos, calcularAvisos, proyectarSaldo, type DatosAvisos } from './motor';

const HOY = '2027-03-10';
const dia = (fecha: string) => new Date(`${fecha}T00:00:00Z`);

let n = 0;
const cargo = (c: Partial<Cargo> & { vence: string }): Cargo => ({
    id: `k${++n}`, clienteId: 'a', clienteNombre: 'Cliente A', clienteColor: '#000', servicioId: 's1',
    servicioTipo: 'SEO', servicioNombrePersonalizado: null, periodo: dia(c.vence), vencimiento: dia(c.vence),
    monto: 100, moneda: 'ARS', montoCubierto: 0, sePuedeQuitar: false, notas: null,
    createdAt: dia(c.vence), updatedAt: dia(c.vence), ...c,
});
const gasto = (g: Partial<GastoFijo> & { proximo: string }): GastoFijo => ({
    id: `g${++n}`, nombre: `Gasto ${n}`, categoria: 'SOFTWARE', monto: 20, moneda: 'USD', frecuencia: 'MENSUAL',
    origenFondos: 'ARQ', modalidadPago: 'AUTOMATICO', vencimientos: [], yaGenero: true,
    fechaInicio: dia('2026-01-01'), proximoVencimiento: dia(g.proximo), fechaFin: null, periodos: [],
    cuotas: null, montoTotal: null, cuotasPagadas: 0, totalPagado: 0, cuotasAnuladas: 0,
    estado: 'ACTIVO', estadoEfectivo: 'ACTIVO', notas: null,
    createdAt: dia('2026-01-01'), updatedAt: dia('2026-01-01'), ...g,
});
const mov = (moneda: 'ARS' | 'USDC', fecha: string, total: number | null, debitoAutomatico = false): DiaDeCuenta =>
    ({ moneda, fecha, total, debitoAutomatico });
const cripto = (venta: number, dia = HOY) => ({ venta, actualizadaAt: `${dia}T12:00:00.000Z`, desactualizada: false });
const datos = (d: Partial<DatosAvisos> = {}): DatosAvisos => ({
    cargos: [], gastosFijos: [], movimientos: { CUENTA: [], CAJA_AHORRO: [], ARQ: [] }, blueVenta: 1500,
    cripto: cripto(1500), ...d,
});

describe('cobros vencidos', () => {
    it('agrupa por cliente, sin mezclar monedas, y sólo cuenta el saldo vencido', () => {
        const avisos = avisosDeCobros(
            [
                cargo({ vence: '2027-02-10', montoCubierto: 40 }),
                cargo({ vence: '2027-03-09' }),
                cargo({ vence: '2027-04-10' }), // no venció: sólo suma a lo pendiente
                cargo({ vence: '2027-01-10', servicioId: 's2', moneda: 'USD', monto: 242, montoCubierto: 154.63 }),
                cargo({ vence: '2027-03-10', clienteId: 'b', servicioId: 's3' }), // vence hoy
                cargo({ vence: '2027-02-10', clienteId: 'b', servicioId: 's3', montoCubierto: 100 }), // cobrado
            ],
            HOY
        );
        expect(avisos).toHaveLength(1);
        expect(avisos[0]).toMatchObject({
            clave: 'cobro:a',
            totales: [{ moneda: 'ARS', monto: 160 }, { moneda: 'USD', monto: 87.37 }],
            servicios: [
                { servicioId: 's1', vencido: 160, pendiente: 260, cargos: [{ saldo: 60 }, { saldo: 100 }] },
                { servicioId: 's2', vencido: 87.37, pendiente: 87.37 },
            ],
        });
        expect(avisos[0].detalle).toMatch(/^3 cargos vencidos/);
    });
});

describe('pagos manuales', () => {
    const manual = (proximo: string, cambios: Partial<GastoFijo> = {}) =>
        gasto({ proximo, modalidadPago: 'MANUAL', origenFondos: 'CUENTA', moneda: 'ARS', ...cambios });

    it('lo vencido suma aunque el cron no haya corrido; lo de hoy y lo próximo, no', () => {
        const g = manual('2027-02-09');
        const { pendientes, proximos } = calcularAvisos(datos({ gastosFijos: [g, manual('2027-03-10')] }), HOY);
        expect(pendientes.map((a) => a.clave)).toEqual([`pago:${g.id}:2027-02-09`, `pago:${g.id}:2027-03-09`]);
        expect(proximos.map((a) => a.vencimiento)).toEqual(['2027-03-10']);
    });

    it('tiene la misma clave antes y después de que el cron cree el vencimiento, y no se duplica', () => {
        const g = manual('2027-03-09');
        const creado = {
            ...g,
            proximoVencimiento: dia('2027-04-09'),
            vencimientos: [
                { vencimiento: '2027-03-09', monto: 20, moneda: 'ARS' as const, numeroCuota: null, estado: 'PENDIENTE' as const },
            ],
        };
        const claves = (f: GastoFijo) =>
            calcularAvisos(datos({ gastosFijos: [f] }), HOY).pendientes.map((a) => a.clave);
        expect(claves(g)).toEqual([`pago:${g.id}:2027-03-09`]);
        expect(claves(creado)).toEqual(claves(g));
        // Aunque la programación volviera a esa fecha, sigue siendo uno solo.
        expect(claves({ ...creado, proximoVencimiento: dia('2027-03-09') })).toEqual(claves(g));
    });

    it('desaparece al pagarlo o descartarlo, y sigue si el gasto se desactivó o pasó a automático', () => {
        const con = (estado: 'PAGADO' | 'DESCARTADO' | 'PENDIENTE', cambios: Partial<GastoFijo> = {}) =>
            calcularAvisos(
                datos({
                    movimientos: { CUENTA: [mov('ARS', '2027-01-01', 1000)], CAJA_AHORRO: [], ARQ: [] },
                    gastosFijos: [
                        manual('2027-06-01', {
                            vencimientos: [{ vencimiento: '2027-03-01', monto: 20, moneda: 'ARS', numeroCuota: null, estado }],
                            ...cambios,
                        }),
                    ],
                }),
                HOY
            ).pendientes.length;
        expect(con('PAGADO')).toBe(0);
        expect(con('DESCARTADO')).toBe(0);
        expect(con('PENDIENTE')).toBe(1);
        expect(con('PENDIENTE', { periodos: [{ desde: '2027-02-01', hasta: null }] })).toBe(1);
        expect(con('PENDIENTE', { modalidadPago: 'AUTOMATICO' })).toBe(1);
    });
});

describe('saldos para débitos automáticos', () => {
    const arqCon = (venta: number | null, saldos: DiaDeCuenta[], ...gastosFijos: GastoFijo[]) =>
        avisosDeSaldos(
            datos({
                gastosFijos,
                cripto: venta === null ? null : cripto(venta),
                movimientos: { CUENTA: [], CAJA_AHORRO: [], ARQ: saldos },
            }),
            HOY
        );
    const arq = (saldos: DiaDeCuenta[], ...gastosFijos: GastoFijo[]) => arqCon(1500, saldos, ...gastosFijos);

    it.each([
        ['2027-03-18', null], // en 8 días
        ['2027-03-17', 'ATENCION'], // en 7
        ['2027-03-13', 'ATENCION'], // en 3
        ['2027-03-12', 'URGENTE'], // en 2
        ['2027-03-10', 'URGENTE'], // hoy
        ['2027-03-09', 'URGENTE'], // atrasado: se debita en la próxima corrida
    ])('débito del %s sin saldo: %s', (proximo, nivel) => {
        expect(arq([], gasto({ proximo }))[0]?.nivel ?? null).toBe(nivel);
    });

    it('con pesos y 0 USDC alcanza si la conversión a cripto venta cubre el débito', () => {
        const debito = gasto({ proximo: '2027-03-12' }); // US$ 20 a 1.500 = $ 30.000
        expect(arq([mov('ARS', '2027-03-01', 30000)], debito)).toEqual([]);
        expect(arq([mov('ARS', '2027-03-01', 29999.99)], debito)).toMatchObject([
            {
                clave: 'saldo:ARQ', moneda: 'USD', nivel: 'URGENTE',
                situacion: { saldo: 19.99, faltante7: 0.01, arq: { ars: 29999.99, usdc: 0 } },
            },
        ]);
    });

    it('con USDC y 0 pesos no necesita cotización', () => {
        const debito = gasto({ proximo: '2027-03-12' });
        expect(arq([mov('USDC', '2027-03-01', 20)], debito)).toEqual([]);
        expect(arqCon(null, [mov('USDC', '2027-03-01', 20)], debito)).toEqual([]);
        expect(arq([mov('USDC', '2027-03-01', 19.5)], debito)).toMatchObject([{ situacion: { faltante7: 0.5 } }]);
    });

    it('con pesos y USDC suma las dos cosas', () => {
        const saldos = (pesos: number) => [mov('USDC', '2027-03-01', 12), mov('ARS', '2027-03-01', pesos)];
        const debito = gasto({ proximo: '2027-03-12' });
        expect(arq(saldos(12000), debito)).toEqual([]);
        expect(arq(saldos(10500), debito)).toMatchObject([{ situacion: { saldo: 19, faltante7: 1 } }]);
    });

    it('acumula todos los débitos, aunque cada uno por separado alcance', () => {
        const saldos = [mov('ARS', '2027-03-01', 60000)]; // US$ 40
        const debitos = [
            gasto({ proximo: '2027-03-11', monto: 20 }),
            gasto({ proximo: '2027-03-14', monto: 14 }),
            gasto({ proximo: '2027-03-17', monto: 23.5 }),
            gasto({ proximo: '2027-04-07', monto: 3 }),
        ];
        for (const debito of debitos) expect(arq(saldos, debito)).toEqual([]);
        const [aviso, ...otros] = arq(saldos, ...debitos, gasto({ proximo: '2027-03-11', modalidadPago: 'MANUAL', monto: 999 }));
        expect(otros).toEqual([]);
        // La urgencia la da el primero que no se cubre (el 17), no el más próximo.
        expect(aviso).toMatchObject({ nivel: 'ATENCION', situacion: { saldo: 40, faltante7: 17.5, faltante30: 20.5 } });
        // El del 11/3 se repite el 11/4, fuera de los 30 días.
        expect(aviso.situacion!.debitos.map((d) => [d.monto, d.saldo, d.cubierto])).toEqual([
            [20, 20, true], [14, 6, true], [23.5, -17.5, false], [3, -20.5, false],
        ]);
        expect(aviso.detalle).toContain('57,5');
    });

    it('varios débitos el mismo día se suman, en cualquier orden', () => {
        const saldos = [mov('ARS', '2027-03-01', 45000)]; // US$ 30
        const uno = gasto({ proximo: '2027-03-12', monto: 20 });
        const otro = gasto({ proximo: '2027-03-12', monto: 10 });
        const tercero = gasto({ proximo: '2027-03-12', monto: 0.01 });
        expect(arq(saldos, uno, otro)).toEqual([]);
        expect(arq(saldos, uno, otro, tercero)).toMatchObject([{ situacion: { faltante7: 0.01 } }]);
        expect(arq(saldos, tercero, otro, uno)).toMatchObject([{ situacion: { faltante7: 0.01 } }]);
    });

    it('un gasto en pesos de ARQ compite por los mismos pesos, y los USDC no lo cubren', () => {
        const enPesos = gasto({ proximo: '2027-03-12', moneda: 'ARS', monto: 15000 });
        expect(arq([mov('ARS', '2027-03-01', 45000)], enPesos, gasto({ proximo: '2027-03-13' }))).toEqual([]);
        expect(arq([mov('ARS', '2027-03-01', 44000)], enPesos, gasto({ proximo: '2027-03-13' }))).toHaveLength(1);
        expect(arq([mov('USDC', '2027-03-01', 500)], enPesos)).toMatchObject([
            { situacion: { faltante7: 10, debitos: [{ cubierto: false }] } },
        ]);
    });

    it('el aviso aparece y desaparece con la cotización, y el detalle guardado no cambia con ella', () => {
        const saldos = [mov('ARS', '2027-03-01', 30000)];
        const debito = gasto({ proximo: '2027-03-12' });
        expect(arqCon(1500, saldos, debito)).toEqual([]);
        const [a, b] = [arqCon(1500.01, saldos, debito)[0], arqCon(2000, saldos, debito)[0]];
        expect([a.situacion!.faltante7, b.situacion!.faltante7]).toEqual([0.01, 5]);
        expect(a.detalle).toBe(b.detalle);
    });

    it('nunca usa el blue, y sin una cotización cripto vigente no dice que alcanza', () => {
        const con = (cambios: Partial<DatosAvisos>, pesos = 9_000_000) =>
            avisosDeSaldos(
                datos({
                    gastosFijos: [gasto({ proximo: '2027-03-12' })],
                    movimientos: { CUENTA: [], CAJA_AHORRO: [], ARQ: [mov('ARS', '2027-03-01', pesos)] },
                    ...cambios,
                }),
                HOY
            );
        expect(con({ blueVenta: 1, cripto: cripto(1500) }, 29000)).toHaveLength(1);
        expect(con({ blueVenta: 99999, cripto: cripto(1500) }, 30000)).toEqual([]);
        expect(con({ cripto: null })).toMatchObject([{ clave: 'saldo:ARQ', situacion: null }]);
        expect(con({ cripto: cripto(0) })).toMatchObject([{ situacion: null }]);
        expect(con({ cripto: cripto(1500, '2027-03-07') })).toEqual([]);
        expect(con({ cripto: cripto(1500, '2027-03-06') })).toMatchObject([{ situacion: null }]);
    });

    it('aplica en su fecha lo que ya está cargado a futuro, no antes', () => {
        for (const [moneda, total] of [['USDC', 20], ['ARS', 30000]] as const) {
            expect(arq([mov(moneda, '2027-03-12', total)], gasto({ proximo: '2027-03-12' }))).toEqual([]);
            expect(arq([mov(moneda, '2027-03-13', total)], gasto({ proximo: '2027-03-12' }))).toHaveLength(1);
        }
    });

    it('un débito ya registrado en USDC no es un descubierto si los pesos lo cubren', () => {
        const debito = mov('USDC', '2027-03-05', -20, true);
        expect(arq([mov('ARS', '2027-03-01', 30000), debito])).toEqual([]);
        // Y no se cuenta dos veces: con US$ 40 en pesos, alcanza para otro de 20.
        expect(arq([mov('ARS', '2027-03-01', 60000), debito], gasto({ proximo: '2027-03-12' }))).toEqual([]);
        expect(arq([mov('ARS', '2027-03-01', 59000), debito], gasto({ proximo: '2027-03-12' }))).toHaveLength(1);
        expect(arq([mov('ARS', '2027-03-01', 15000), debito])).toMatchObject([
            { nivel: 'URGENTE', situacion: { negativo: true, saldo: -10, faltante7: 10 } },
        ]);
    });

    it('sigue avisando si un débito dejó la cuenta sin fondos, hasta recuperarlos en pesos o USDC', () => {
        const debito = mov('USDC', '2027-03-05', -20, true);
        expect(arq([debito])).toMatchObject([{ nivel: 'URGENTE', situacion: { negativo: true, faltante7: 20 } }]);
        expect(arq([debito, mov('USDC', '2027-03-08', 20)])).toEqual([]);
        expect(arq([debito, mov('ARS', '2027-03-08', 30000)])).toEqual([]);
        // El pase de pesos a USDC del mismo día se evalúa completo.
        expect(arq([mov('ARS', '2027-03-05', 30000), debito])).toEqual([]);
        // Un negativo que no viene de un débito automático no es un aviso.
        expect(arq([mov('USDC', '2027-03-05', -20)])).toEqual([]);
        const dia = (fecha: string, ars: number, debitoAutomatico = false) => ({ fecha, ars, usdc: 0, debitoAutomatico });
        expect(
            proyectarSaldo([dia('2027-03-05', -20, true), dia('2027-03-06', 30), dia('2027-03-07', -15)], [], HOY)
        ).toMatchObject({ saldoHoy: { ars: -5 }, negativo: false });
    });

    it('un débito en dólares de Mercado Pago se estima con el blue; sin cotización no dice que alcanza', () => {
        const con = (blueVenta: number | null, saldo: number | null) =>
            avisosDeSaldos(
                datos({
                    blueVenta,
                    cripto: cripto(9999),
                    gastosFijos: [gasto({ proximo: '2027-03-12', origenFondos: 'CUENTA' })],
                    movimientos: { CUENTA: saldo === null ? null : [mov('ARS', '2027-01-01', saldo)], CAJA_AHORRO: [], ARQ: [] },
                }),
                HOY
            );
        expect(con(1500, 30000)).toEqual([]);
        expect(con(1500, 29999)).toMatchObject([{ clave: 'saldo:CUENTA', moneda: 'ARS', situacion: { faltante7: 1, arq: null } }]);
        expect(con(null, 999999)).toMatchObject([{ situacion: null }]);
        expect(con(1500, null)).toMatchObject([{ situacion: null }]);
    });

    it('no proyecta débitos desactivados ni posteriores a la finalización', () => {
        expect(arq([], gasto({ proximo: '2027-03-12', periodos: [{ desde: '2027-03-01', hasta: null }] }))).toEqual([]);
        expect(arq([], gasto({ proximo: '2027-03-12', fechaFin: '2027-03-11' }))).toEqual([]);
        expect(arq([], gasto({ proximo: '2027-03-12', fechaFin: '2027-03-12' }))).toHaveLength(1);
    });
});

describe('capacidad de ARQ (Balance Mensual y Avisos)', () => {
    it('USDC + pesos / cripto venta, sin sumar el mismo dinero dos veces', () => {
        expect(capacidadArqUsd({ ars: 30000, usdc: 0 }, 1500)).toBe(20);
        expect(capacidadArqUsd({ ars: 0, usdc: 7.5 }, null)).toBe(7.5);
        expect(capacidadArqUsd({ ars: 30000, usdc: 7.5 }, 1500)).toBe(27.5);
        expect(capacidadArqUsd({ ars: 30000, usdc: -5 }, 1500)).toBe(15);
        expect(capacidadArqUsd({ ars: 30000, usdc: 5 }, null)).toBeNull();
        expect(capacidadArqUsd({ ars: 30000, usdc: 5 }, 0)).toBeNull();
    });

    it('lo que se muestra nunca supera lo que hay', () => {
        expect([redondearCapacidad(19.999), redondearCapacidad(0.29), redondearCapacidad(20)]).toEqual([19.99, 0.29, 20]);
    });

    it('los pesos libres son los que quedan después de cubrir los dólares', () => {
        expect(pesosLibresArq({ ars: 30000, usdc: 100 }, null)).toBe(30000);
        expect(pesosLibresArq({ ars: 30000, usdc: -20 }, 1500)).toBe(0);
        expect(pesosLibresArq({ ars: 30000, usdc: -20 }, null)).toBeNull();
    });
});

describe('reparto de un pago de ARQ', () => {
    it.each([
        ['sólo pesos', 20, 0, 1745.13, { usdc: 0, ars: 34902.6 }],
        ['sólo USDC', 20, 20, 1745.13, null],
        ['USDC de sobra', 20, 500, 1745.13, null],
        ['las dos cosas', 23.5, 3.5, 1500, { usdc: 3.5, ars: 30000 }],
        ['USDC con 6 decimales', 10, 0.123456, 1500, { usdc: 0.123456, ars: 14814.82 }],
        ['USDC en negativo: no se usan', 20, -5, 1500, { usdc: 0, ars: 30000 }],
        ['medio centavo, como Postgres', 1, 0, 1.005, { usdc: 0, ars: 1.01 }],
    ])('%s', (_, monto, usdc, venta, esperado) => {
        expect(repartirPagoArq(monto, usdc, venta)).toEqual(esperado);
    });

    it('registrar el pago no cambia la capacidad total más que en su importe', () => {
        for (const saldo of [{ ars: 90000, usdc: 0 }, { ars: 90000, usdc: 7.25 }]) {
            const reparto = repartirPagoArq(20, saldo.usdc, 1500)!;
            const despues = { ars: saldo.ars - reparto.ars, usdc: saldo.usdc - reparto.usdc };
            expect(capacidadArqUsd(despues, 1500)).toBeCloseTo(capacidadArqUsd(saldo, 1500)! - 20, 6);
        }
    });

    it('al registrar tarde no usa USDC que ya se gastaron después', () => {
        const dias = [
            mov('USDC', '2027-03-01', 30), mov('ARS', '2027-03-01', 999), mov('USDC', '2027-03-08', -25), mov('USDC', '2027-03-09', 40),
        ];
        expect(['2027-02-28', '2027-03-05', '2027-03-08', '2027-03-09'].map((d) => usdcDisponibles(dias, d)))
            .toEqual([0, 5, 5, 45]);
        expect(usdcDisponibles([], '2027-03-05')).toBe(0);
    });
});

it('primero lo urgente y más viejo', () => {
    const { pendientes } = calcularAvisos(
        datos({
            cargos: [cargo({ vence: '2027-02-01', clienteId: 'nuevo' }), cargo({ vence: '2027-01-01', clienteId: 'viejo' })],
            gastosFijos: [gasto({ proximo: '2027-03-16' })],
        }),
        HOY
    );
    expect(pendientes.map((a) => a.clave)).toEqual(['cobro:viejo', 'cobro:nuevo', 'saldo:ARQ']);
});
