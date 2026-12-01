import { describe, expect, it } from 'vitest';
import {
    CalendarioGastoFijo,
    fechasDePago,
    periodoSinVigencia,
    proximoPago,
    proximoVencimientoAlEditar,
    quedanPagosDesde,
    siguientePago,
} from './calendario';
import { GastoFijoSchema } from './schema';
import type { FrecuenciaGasto } from './types';
import { dateToSqlDateString } from '@/lib/utils';

const dia = (fecha: string) => new Date(`${fecha}T00:00:00Z`);
const texto = (fecha: Date | null) => fecha && dateToSqlDateString(fecha);
const regla = (inicio: string, frecuencia: FrecuenciaGasto = 'MENSUAL') => ({ fechaInicio: dia(inicio), frecuencia });

describe('siguientePago', () => {
    it('mensual a fin de mes: usa el último día y después vuelve al original', () => {
        expect(fechasDePago(regla('2027-01-31'), null, 5)).toEqual([
            '2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31',
        ]);
    });

    it('mensual en un febrero bisiesto y al cruzar de año', () => {
        expect(fechasDePago(regla('2027-12-30'), null, 4)).toEqual(['2027-12-30', '2028-01-30', '2028-02-29', '2028-03-30']);
    });

    it('anual desde un 29/02 vuelve al 29 en el próximo bisiesto', () => {
        expect(fechasDePago(regla('2028-02-29', 'ANUAL'), null, 5)).toEqual([
            '2028-02-29', '2029-02-28', '2030-02-28', '2031-02-28', '2032-02-29',
        ]);
    });

    it('cada 30 días son 30 días exactos', () => {
        expect(texto(siguientePago(dia('2028-02-10'), regla('2028-02-10', 'MENSUAL_30_DIAS')))).toBe('2028-03-11');
    });

    it('el día 1 a las 00:00 UTC sigue siendo el día 1 (no depende de la zona horaria)', () => {
        expect(texto(siguientePago(dia('2026-12-01'), regla('2026-11-01')))).toBe('2027-01-01');
    });
});

describe('proximoPago', () => {
    const gasto = (fechaFin: string | null): CalendarioGastoFijo => ({
        ...regla('2026-11-15'),
        proximoVencimiento: dia('2026-12-15'),
        fechaFin,
        periodos: [],
    });

    it('saltea los pagos desactivados sin mover la programación (mensual, 30 días y anual)', () => {
        const con = (frecuencia: FrecuenciaGasto, hasta: string | null) =>
            texto(proximoPago({ ...gasto(null), frecuencia, periodos: [{ desde: '2026-12-01', hasta }] }));
        expect(con('MENSUAL', '2027-01-15')).toBe('2027-01-15'); // el día de la reactivación ya cuenta
        expect(con('MENSUAL', '2027-01-16')).toBe('2027-02-15');
        expect(con('MENSUAL_30_DIAS', '2027-01-15')).toBe('2027-02-13'); // 15/12 → 14/1 → 13/2
        expect(con('ANUAL', '2027-01-15')).toBe('2027-12-15');
        expect(con('MENSUAL', null)).toBeNull();
    });

    it('lo anterior a la desactivación se genera igual, y nunca pasa de la finalización', () => {
        expect(texto(proximoPago({ ...gasto(null), periodos: [{ desde: '2026-12-16', hasta: null }] }))).toBe('2026-12-15');
        expect(proximoPago({ ...gasto('2027-01-31'), periodos: [{ desde: '2026-12-01', hasta: '2027-02-01' }] })).toBeNull();
    });

    it('la finalización es inclusive', () => {
        expect(texto(proximoPago(gasto(null)))).toBe('2026-12-15');
        expect(texto(proximoPago(gasto('2026-12-15')))).toBe('2026-12-15');
        expect(proximoPago(gasto('2026-12-14'))).toBeNull();
    });
});

describe('quedanPagosDesde', () => {
    it('sin finalización cuenta siempre', () => {
        expect(quedanPagosDesde({ ...regla('2020-01-01'), fechaFin: null }, dia('2090-01-01'))).toBe(true);
    });

    it('mensual: cuenta hasta el mes de su último pago', () => {
        const gasto = { ...regla('2026-11-15'), fechaFin: '2027-02-14' };
        expect(quedanPagosDesde(gasto, dia('2027-01-01'))).toBe(true);
        expect(quedanPagosDesde(gasto, dia('2027-02-01'))).toBe(false); // el del 15/02 queda afuera
        expect(quedanPagosDesde({ ...gasto, fechaFin: '2027-02-15' }, dia('2027-02-01'))).toBe(true);
    });

    it('mensual del 31 que termina el 28/02: incluye febrero', () => {
        expect(quedanPagosDesde({ ...regla('2026-12-31'), fechaFin: '2027-02-28' }, dia('2027-02-01'))).toBe(true);
        expect(quedanPagosDesde({ ...regla('2026-12-31'), fechaFin: '2027-02-28' }, dia('2027-03-01'))).toBe(false);
    });

    it('anual: deja de contar después de su último pago', () => {
        const gasto = { ...regla('2026-03-10', 'ANUAL' as const), fechaFin: '2027-12-31' };
        expect(quedanPagosDesde(gasto, dia('2027-03-01'))).toBe(true);
        expect(quedanPagosDesde(gasto, dia('2027-04-01'))).toBe(false);
    });
});

describe('proximoVencimientoAlEditar', () => {
    const actual: CalendarioGastoFijo = {
        ...regla('2026-01-10'),
        proximoVencimiento: dia('2026-12-10'),
        fechaFin: null,
        periodos: [],
    };

    it('sin cambiar el ciclo no mueve el vencimiento', () => {
        expect(texto(proximoVencimientoAlEditar(actual, actual))).toBe('2026-12-10');
    });

    it('al cambiar el ciclo, es un período después del inicio (como siempre)', () => {
        expect(texto(proximoVencimientoAlEditar(actual, regla('2026-11-20')))).toBe('2026-12-20');
    });

    describe('nunca vuelve a generar lo que ya se generó', () => {
        const editar = (
            [inicio, frecuencia, proximo]: [string, FrecuenciaGasto, string],
            [nuevoInicio, nuevaFrecuencia]: [string, FrecuenciaGasto]
        ) =>
            texto(
                proximoVencimientoAlEditar(
                    { ...regla(inicio, frecuencia), proximoVencimiento: dia(proximo) },
                    regla(nuevoInicio, nuevaFrecuencia)
                )
            );

        it.each<[string, [string, FrecuenciaGasto, string], [string, FrecuenciaGasto], string]>([
            // Los dos casos que antes volvían a registrar cuatro meses pagados.
            ['un día después', ['2026-07-15', 'MENSUAL', '2026-12-15'], ['2026-07-16', 'MENSUAL'], '2026-12-16'],
            ['de mensual a cada 30 días', ['2026-07-15', 'MENSUAL', '2026-12-15'], ['2026-07-15', 'MENSUAL_30_DIAS'], '2026-12-12'],
            ['un día antes', ['2026-07-15', 'MENSUAL', '2026-12-15'], ['2026-07-01', 'MENSUAL'], '2026-12-01'],
            ['del 1 al 20, sin repetir noviembre', ['2026-07-01', 'MENSUAL', '2026-12-01'], ['2026-07-20', 'MENSUAL'], '2026-12-20'],
            ['un inicio muy anterior', ['2026-07-15', 'MENSUAL', '2026-12-15'], ['2024-01-10', 'MENSUAL'], '2026-12-10'],
            ['un inicio futuro', ['2026-07-15', 'MENSUAL', '2026-12-15'], ['2027-05-10', 'MENSUAL'], '2027-06-10'],
            ['de mensual a anual', ['2026-07-15', 'MENSUAL', '2026-12-15'], ['2025-07-15', 'ANUAL'], '2027-07-15'],
            ['cada 30 días, un día antes', ['2026-08-12', 'MENSUAL_30_DIAS', '2026-12-10'], ['2026-08-11', 'MENSUAL_30_DIAS'], '2026-12-09'],
            ['cada 30 días a mensual, sin repetir noviembre', ['2026-08-12', 'MENSUAL_30_DIAS', '2026-12-10'], ['2026-08-26', 'MENSUAL'], '2026-12-26'],
            ['de anual a mensual: el año ya está pagado', ['2025-03-10', 'ANUAL', '2027-03-10'], ['2025-03-10', 'MENSUAL'], '2027-03-10'],
            ['anual, dos días después', ['2025-03-10', 'ANUAL', '2027-03-10'], ['2025-03-12', 'ANUAL'], '2027-03-12'],
        ])('%s', (_, antes, despues, esperado) => {
            expect(editar(antes, despues)).toBe(esperado);
        });

        it('ida y vuelta queda como estaba', () => {
            const ida = proximoVencimientoAlEditar(
                { ...regla('2026-07-15'), proximoVencimiento: dia('2026-12-15') },
                regla('2026-07-16')
            );
            expect(
                texto(proximoVencimientoAlEditar({ ...regla('2026-07-16'), proximoVencimiento: ida }, regla('2026-07-15')))
            ).toBe('2026-12-15');
        });

        it('si nunca generó nada, se puede corregir el inicio hacia atrás', () => {
            const nuevo = { ...regla('2026-11-20'), proximoVencimiento: dia('2026-12-20') };
            expect(texto(proximoVencimientoAlEditar(nuevo, regla('2026-09-20'), false))).toBe('2026-10-20');
        });
    });

    it('al reabrir uno terminado saltea los períodos en que no estuvo vigente, e incluye el de hoy', () => {
        const reabrir = (hoy: string) =>
            texto(proximoPago({ ...actual, periodos: [periodoSinVigencia('2026-11-30', hoy)] }));
        expect(periodoSinVigencia('2026-11-30', '2027-03-05')).toEqual({ desde: '2026-12-01', hasta: '2027-03-05' });
        expect(reabrir('2027-03-05')).toBe('2027-03-10');
        expect(reabrir('2027-03-10')).toBe('2027-03-10');
        expect(reabrir('2027-03-11')).toBe('2027-04-10');
    });
});

describe('GastoFijoSchema', () => {
    const datos = {
        nombre: 'Prueba',
        categoria: 'SOFTWARE',
        monto: '100',
        moneda: 'ARS',
        frecuencia: 'MENSUAL',
        fechaInicio: dia('2026-11-15'),
    };
    const valido = (cambios: object) => GastoFijoSchema.safeParse({ ...datos, ...cambios }).success;

    it('la finalización es opcional y no puede ser anterior al inicio', () => {
        expect(GastoFijoSchema.parse(datos).fechaFin).toBeNull();
        expect(valido({ fechaFin: '2026-11-15' })).toBe(true);
        expect(valido({ fechaFin: '2026-11-14' })).toBe(false);
        expect(valido({ fechaFin: '2027-02-29' })).toBe(false); // no existe
    });

    it('un plan necesita entre 2 y 120 cuotas, y un gasto común las ignora', () => {
        expect(valido({ enCuotas: true, cuotas: '6' })).toBe(true);
        for (const cuotas of ['', '1', '121', '2,5', 'seis']) expect(valido({ enCuotas: true, cuotas })).toBe(false);
        expect(valido({ enCuotas: true, cuotas: '3', monto: '0,02' })).toBe(false);
        expect(valido({ enCuotas: false, cuotas: 'seis' })).toBe(true);
    });

    it('sólo acepta las cinco categorías de gastos fijos', () => {
        for (const categoria of ['SOFTWARE', 'EQUIPAMIENTO', 'OFICINA', 'IMPUESTOS', 'OTRO']) {
            expect(valido({ categoria })).toBe(true);
        }
        expect(valido({ categoria: 'HOSTING' })).toBe(false);
        expect(valido({ categoria: 'MARKETING' })).toBe(false);
    });
});
