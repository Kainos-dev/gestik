import { describe, expect, it } from 'vitest';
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
const datos = (d: Partial<DatosAvisos> = {}): DatosAvisos => ({
    cargos: [], gastosFijos: [], movimientos: { CUENTA: [], CAJA_AHORRO: [], ARQ: [] }, blueVenta: 1500, ...d,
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
    const arq = (saldos: DiaDeCuenta[], ...gastosFijos: GastoFijo[]) =>
        avisosDeSaldos(datos({ gastosFijos, movimientos: { CUENTA: [], CAJA_AHORRO: [], ARQ: saldos } }), HOY);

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

    it('los pesos de ARQ no cubren débitos en USDC, ni al revés', () => {
        const pesos = [mov('ARS', '2027-03-01', 90000)];
        expect(arq(pesos, gasto({ proximo: '2027-03-12' }))).toMatchObject([
            { clave: 'saldo:ARQ:USDC', situacion: { saldo: 0, faltante7: 20 } },
        ]);
        expect(arq([mov('USDC', '2027-03-01', 500)], gasto({ proximo: '2027-03-12', moneda: 'ARS' }))).toMatchObject([
            { clave: 'saldo:ARQ:ARS', situacion: { saldo: 0, faltante7: 20 } },
        ]);
        expect(arq([mov('USDC', '2027-03-01', 20)], gasto({ proximo: '2027-03-12' }))).toEqual([]);
    });

    it('junta los débitos de una cuenta en un solo aviso, con lo que falta a 7 y a 30 días', () => {
        const [aviso, ...otros] = arq(
            [],
            gasto({ proximo: '2027-03-16', monto: 20 }),
            gasto({ proximo: '2027-03-15', monto: 14 }),
            gasto({ proximo: '2027-03-24', monto: 23.5 }),
            gasto({ proximo: '2027-04-07', monto: 3 }),
            gasto({ proximo: '2027-03-11', modalidadPago: 'MANUAL', monto: 999 }) // uno manual no cuenta
        );
        expect(otros).toEqual([]);
        expect(aviso.situacion).toMatchObject({ faltante7: 34, faltante30: 60.5 });
        expect(aviso.situacion!.debitos.map((d) => d.saldo)).toEqual([-14, -34, -57.5, -60.5]);
    });

    it('aplica en su fecha lo que ya está cargado a futuro, no antes', () => {
        const aTiempo = [mov('USDC', '2027-03-12', 20)];
        const tarde = [mov('USDC', '2027-03-13', 20)];
        expect(arq(aTiempo, gasto({ proximo: '2027-03-12' }))).toEqual([]);
        expect(arq(tarde, gasto({ proximo: '2027-03-12' }))).toHaveLength(1);
    });

    it('sigue avisando si un débito ya dejó el saldo en negativo, hasta recuperarlo', () => {
        const debito = mov('USDC', '2027-03-05', -20, true);
        expect(arq([debito])).toMatchObject([{ nivel: 'URGENTE', situacion: { negativo: true, faltante7: 20 } }]);
        expect(arq([debito, mov('USDC', '2027-03-08', 20)])).toEqual([]);
        // Un negativo que no viene de un débito automático no es un aviso.
        expect(arq([mov('USDC', '2027-03-05', -20)])).toEqual([]);
        expect(
            proyectarSaldo([debito, mov('USDC', '2027-03-06', 30), mov('USDC', '2027-03-07', -15)] as never, [], HOY)
        ).toMatchObject({ saldo: -5, negativo: false });
    });

    it('un débito en dólares de Mercado Pago se estima con el blue; sin cotización no dice que alcanza', () => {
        const con = (blueVenta: number | null, saldo: number | null) =>
            avisosDeSaldos(
                datos({
                    blueVenta,
                    gastosFijos: [gasto({ proximo: '2027-03-12', origenFondos: 'CUENTA' })],
                    movimientos: { CUENTA: saldo === null ? null : [mov('ARS', '2027-01-01', saldo)], CAJA_AHORRO: [], ARQ: [] },
                }),
                HOY
            );
        expect(con(1500, 30000)).toEqual([]);
        expect(con(1500, 29999)).toMatchObject([{ clave: 'saldo:CUENTA:ARS', situacion: { faltante7: 1 } }]);
        expect(con(null, 999999)).toMatchObject([{ situacion: null }]);
        expect(con(1500, null)).toMatchObject([{ situacion: null }]);
    });

    it('no proyecta débitos desactivados ni posteriores a la finalización', () => {
        expect(arq([], gasto({ proximo: '2027-03-12', periodos: [{ desde: '2027-03-01', hasta: null }] }))).toEqual([]);
        expect(arq([], gasto({ proximo: '2027-03-12', fechaFin: '2027-03-11' }))).toEqual([]);
        expect(arq([], gasto({ proximo: '2027-03-12', fechaFin: '2027-03-12' }))).toHaveLength(1);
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
    expect(pendientes.map((a) => a.clave)).toEqual(['cobro:viejo', 'cobro:nuevo', 'saldo:ARQ:USDC']);
});
