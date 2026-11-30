import { describe, expect, it } from 'vitest';
import {
    CalendarioGastoFijo,
    fechasDePago,
    proximoPago,
    proximoVencimientoAlEditar,
    quedanPagosDesde,
    seReabre,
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
    };

    it('sin cambiar el ciclo no mueve el vencimiento, aunque se agregue o quite la finalización', () => {
        const editar = (antes: string | null, despues: string | null) =>
            texto(proximoVencimientoAlEditar({ ...actual, fechaFin: antes }, { ...actual, fechaFin: despues }, '2026-11-30'));
        expect(editar(null, '2027-01-31')).toBe('2026-12-10');
        expect(editar('2027-01-31', null)).toBe('2026-12-10');
    });

    it('al cambiar el ciclo, es un período después del inicio (como siempre)', () => {
        const nuevo = { ...regla('2026-11-20'), fechaFin: null };
        expect(texto(proximoVencimientoAlEditar(actual, nuevo, '2026-11-30'))).toBe('2026-12-20');
    });

    it('al reabrir uno terminado saltea los períodos en que no estuvo vigente, e incluye el de hoy', () => {
        const terminado = { ...actual, fechaFin: '2026-11-30' };
        const reabrir = (hoy: string) => texto(proximoVencimientoAlEditar(terminado, { ...actual, fechaFin: null }, hoy));
        expect(reabrir('2027-03-05')).toBe('2027-03-10');
        expect(reabrir('2027-03-10')).toBe('2027-03-10');
        expect(reabrir('2027-03-11')).toBe('2027-04-10');
    });
});

describe('seReabre', () => {
    it('sólo si ya había terminado y la nueva fecha es posterior o no hay', () => {
        const hoy = '2027-01-15';
        expect(seReabre('2027-01-14', null, hoy)).toBe(true);
        expect(seReabre('2027-01-14', '2027-06-30', hoy)).toBe(true);
        expect(seReabre('2027-01-14', '2027-01-14', hoy)).toBe(false);
        expect(seReabre('2027-01-14', '2027-01-01', hoy)).toBe(false);
        expect(seReabre('2027-01-15', null, hoy)).toBe(false); // hoy es su último día
        expect(seReabre(null, '2027-06-30', hoy)).toBe(false);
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

    it('sólo acepta las cinco categorías de gastos fijos', () => {
        for (const categoria of ['SOFTWARE', 'EQUIPAMIENTO', 'OFICINA', 'IMPUESTOS', 'OTRO']) {
            expect(valido({ categoria })).toBe(true);
        }
        expect(valido({ categoria: 'HOSTING' })).toBe(false);
        expect(valido({ categoria: 'MARKETING' })).toBe(false);
    });
});
