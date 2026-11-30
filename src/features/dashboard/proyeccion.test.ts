import { describe, expect, it } from 'vitest';
import { CalendarioServicio } from '@/features/services/calendario';
import { cobrosProyectadosEnMes } from './proyeccion';

const utc = (s: string) => new Date(`${s}T00:00:00Z`);
const mes = (anio: number, m: number) => new Date(Date.UTC(anio, m - 1, 1));
const fechas = (s: CalendarioServicio, m: Date) => cobrosProyectadosEnMes(s, m).map((f) => f.toISOString().slice(0, 10));

// Servicio que se cobra los días 1, con noviembre ya generado.
const dia1: CalendarioServicio = {
    fechaInicio: utc('2026-07-01'),
    frecuencia: 'MENSUAL',
    venceFinDeMes: false,
    proximoVencimiento: utc('2026-12-01'),
    ultimoVencimiento: utc('2026-11-01'),
    fechaFin: null,
    cobrarDesde: null,
    periodos: [],
};

// Servicio que se cobra el último día de cada mes.
const finDeMes: CalendarioServicio = {
    ...dia1,
    fechaInicio: utc('2026-10-15'),
    venceFinDeMes: true,
    proximoVencimiento: utc('2026-11-30'),
    ultimoVencimiento: utc('2026-10-31'),
};

describe('cobrosProyectadosEnMes', () => {
    it('cada período se cobra el día en que empieza', () => {
        expect(fechas(dia1, mes(2026, 12))).toEqual(['2026-12-01']);
        expect(fechas(dia1, mes(2027, 1))).toEqual(['2027-01-01']);
    });

    it('un cobro del día 1 a las 00:00 UTC cae en ese mes, nunca en el anterior', () => {
        expect(fechas(dia1, mes(2026, 11))).toEqual([]);
        expect(fechas(dia1, new Date('2026-12-31T23:59:59Z'))).toEqual(['2026-12-01']);
    });

    it('se proyecta exactamente un cobro por mes', () => {
        for (let m = 1; m <= 12; m++) expect(fechas(dia1, mes(2027, m))).toHaveLength(1);
    });

    it('último día del mes: 30/11, 31/12, 31/01, 28/02', () => {
        expect(fechas(finDeMes, mes(2026, 11))).toEqual(['2026-11-30']);
        expect(fechas(finDeMes, mes(2026, 12))).toEqual(['2026-12-31']);
        expect(fechas(finDeMes, mes(2027, 1))).toEqual(['2027-01-31']);
        expect(fechas(finDeMes, mes(2027, 2))).toEqual(['2027-02-28']);
    });

    it('un servicio único no se proyecta', () => {
        expect(fechas({ ...dia1, frecuencia: 'UNICO' }, mes(2026, 12))).toEqual([]);
    });

    it('anual: sólo en el mes en que se cobra', () => {
        const anual: CalendarioServicio = {
            ...dia1, frecuencia: 'ANUAL', fechaInicio: utc('2026-03-01'),
            proximoVencimiento: utc('2027-03-01'), ultimoVencimiento: utc('2026-03-01'),
        };
        expect(fechas(anual, mes(2027, 3))).toEqual(['2027-03-01']);
        expect(fechas(anual, mes(2027, 4))).toEqual([]);
        expect(fechas(anual, mes(2028, 3))).toEqual(['2028-03-01']);
    });
});

describe('regresión: ni cobros dobles ni salteados en diciembre 2026', () => {
    it('mantenimiento: el cargo viejo que vence el 1/12 ya es el de diciembre, no se proyecta otro', () => {
        const mantenimiento = { ...dia1, ultimoVencimiento: utc('2026-12-01') };
        expect(fechas(mantenimiento, mes(2026, 12))).toEqual([]);
        expect(fechas(mantenimiento, mes(2027, 1))).toEqual(['2027-01-01']);
    });

    it('marketing: reiniciado el 1/12 sin cargo, se proyecta una sola vez aunque el próximo guardado sea enero', () => {
        const marketing = { ...dia1, fechaInicio: utc('2026-12-01'), proximoVencimiento: utc('2027-01-01') };
        expect(fechas(marketing, mes(2026, 11))).toEqual([]);
        expect(fechas(marketing, mes(2026, 12))).toEqual(['2026-12-01']);
        expect(fechas(marketing, mes(2027, 1))).toEqual(['2027-01-01']);
    });
});

describe('fecha de finalización', () => {
    const hasta = (fechaFin: string | null) => ({ ...dia1, fechaFin });

    it.each([
        ['A: el mismo día del cobro', '2026-12-01', ['2026-12-01']],
        ['B: después del cobro del mes', '2026-12-31', ['2026-12-01']],
        ['C: el día anterior al cobro', '2026-11-30', []],
    ])('caso %s', (_caso, fechaFin, diciembre) => {
        expect(fechas(hasta(fechaFin), mes(2026, 12))).toEqual(diciembre);
        expect(fechas(hasta(fechaFin), mes(2027, 1))).toEqual([]);
    });

    it('sin fecha sigue indefinidamente; extenderla recupera los cobros sin duplicar', () => {
        expect(fechas(hasta(null), mes(2027, 6))).toEqual(['2027-06-01']);
        expect(fechas(hasta('2027-02-15'), mes(2027, 2))).toEqual(['2027-02-01']);
        expect(fechas(hasta('2027-02-15'), mes(2027, 3))).toEqual([]);
    });
});
