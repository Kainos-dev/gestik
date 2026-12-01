import { describe, expect, it } from 'vitest';
import {
    CalendarioServicio,
    estadoEfectivo,
    fechasDeCobro,
    hoyEnArgentina,
    inicioPeriodoActual,
    primerCobro,
    proximoCobroSinCargo,
    proximoVencimientoAlEditar,
    seReactiva,
    siguienteCobro,
} from './calendario';
import { ServicioSchema } from './schema';

const utc = (s: string) => new Date(`${s}T00:00:00Z`);
const iso = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;

const base: CalendarioServicio = {
    fechaInicio: utc('2026-05-15'),
    frecuencia: 'MENSUAL',
    venceFinDeMes: false,
    proximoVencimiento: utc('2026-12-15'),
    ultimoVencimiento: utc('2026-12-15'), // cargo de la vieja "pospago"
    fechaFin: null,
    cobrarDesde: null,
    periodos: [],
};

describe('reactivación', () => {
    it('saltea los meses en pausa y cobra el mismo día si coincide', () => {
        const pausado = { ...base, proximoVencimiento: utc('2026-12-15'), ultimoVencimiento: utc('2026-11-15') };
        expect(iso(proximoCobroSinCargo({ ...pausado, cobrarDesde: '2027-03-10' }))).toBe('2027-03-15');
        expect(iso(proximoCobroSinCargo({ ...pausado, cobrarDesde: '2027-03-15' }))).toBe('2027-03-15');
        expect(iso(proximoCobroSinCargo({ ...pausado, cobrarDesde: '2027-03-16' }))).toBe('2027-04-15');
    });

    it('la regla del primer cobro sin generar no revive un mes en pausa', () => {
        const reiniciado = {
            ...base, fechaInicio: utc('2026-12-30'), venceFinDeMes: true,
            proximoVencimiento: utc('2027-01-31'), ultimoVencimiento: utc('2026-10-22'),
        };
        expect(iso(proximoCobroSinCargo(reiniciado))).toBe('2026-12-31');
        expect(iso(proximoCobroSinCargo({ ...reiniciado, cobrarDesde: '2027-03-05' }))).toBe('2027-03-31');
    });

    it('detecta la reactivación manual y la de un servicio que terminó por fecha', () => {
        const hoy = '2027-03-05';
        const activo = { estado: 'ACTIVO', fechaFin: null } as const;
        expect(seReactiva({ estado: 'PAUSADO', fechaFin: null }, activo, hoy)).toBe(true);
        expect(seReactiva({ estado: 'FINALIZADO', fechaFin: null }, activo, hoy)).toBe(true);
        expect(seReactiva({ estado: 'ACTIVO', fechaFin: '2026-12-31' }, activo, hoy)).toBe(true);
        expect(seReactiva({ estado: 'PAUSADO', fechaFin: null }, { estado: 'ACTIVO', fechaFin: '2026-12-31' }, hoy)).toBe(false);
        expect(seReactiva(activo, activo, hoy)).toBe(false);
    });
});

describe('proximoCobroSinCargo', () => {
    it('no repite el mes cubierto por un cargo de la vieja pospago', () => {
        expect(iso(proximoCobroSinCargo(base))).toBe('2027-01-15');
    });

    it('un servicio de la vieja anticipado sigue igual', () => {
        const anticipado = { ...base, ultimoVencimiento: utc('2026-11-15') };
        expect(iso(proximoCobroSinCargo(anticipado))).toBe('2026-12-15');
    });

    it('cambiar el día de cobro no genera un segundo cobro en el mismo mes', () => {
        const proximoVencimiento = proximoVencimientoAlEditar(base, { ...base, venceFinDeMes: true });
        expect(iso(proximoVencimiento)).toBe('2026-12-31');
        expect(iso(proximoCobroSinCargo({ ...base, venceFinDeMes: true, proximoVencimiento }))).toBe('2027-01-31');
    });

    it('devuelve null si el próximo cobro es posterior a la finalización', () => {
        expect(proximoCobroSinCargo({ ...base, fechaFin: '2027-01-14' })).toBeNull();
        expect(iso(proximoCobroSinCargo({ ...base, fechaFin: '2027-01-15' }))).toBe('2027-01-15');
    });
});

describe('proximoVencimientoAlEditar', () => {
    it('sin cambios de ciclo no toca lo guardado', () => {
        expect(iso(proximoVencimientoAlEditar(base, base))).toBe('2026-12-15');
    });

    it('con un inicio nuevo arranca en ese inicio: no se saltea el primer cobro', () => {
        const actual = { ...base, ultimoVencimiento: utc('2026-11-01') };
        expect(iso(proximoVencimientoAlEditar(actual, { ...base, fechaInicio: utc('2026-12-01') }))).toBe('2026-12-01');
    });

    it('correr el inicio hacia atrás no rellena meses viejos', () => {
        expect(iso(proximoVencimientoAlEditar(base, { ...base, fechaInicio: utc('2026-01-10') }))).toBe('2027-01-10');
    });
});

describe('meses cortos y zona horaria', () => {
    it('31/01 pasa a 28/02 y vuelve al 31/03, sin saltearse febrero', () => {
        const regla = { fechaInicio: utc('2027-01-31'), frecuencia: 'MENSUAL' as const, venceFinDeMes: false };
        const feb = siguienteCobro(utc('2027-01-31'), regla)!;
        expect(iso(feb)).toBe('2027-02-28');
        expect(iso(siguienteCobro(feb, regla))).toBe('2027-03-31');
    });

    it('a fin de mes, el primer cobro es el último día del mes de inicio', () => {
        expect(iso(primerCobro({ fechaInicio: utc('2026-12-10'), frecuencia: 'MENSUAL', venceFinDeMes: true }))).toBe('2026-12-31');
    });

    it('el servicio termina al pasar el día en Argentina, no en UTC', () => {
        // 22:00 del 1/12 en Argentina ya es 2/12 en UTC.
        expect(hoyEnArgentina(new Date('2026-12-02T01:00:00Z'))).toBe('2026-12-01');
        expect(hoyEnArgentina(new Date('2026-12-02T03:00:00Z'))).toBe('2026-12-02');
        expect(estadoEfectivo('ACTIVO', '2026-12-01', '2026-12-01')).toBe('ACTIVO');
        expect(estadoEfectivo('ACTIVO', '2026-12-01', '2026-12-02')).toBe('FINALIZADO');
        expect(estadoEfectivo('PAUSADO', null, '2026-12-02')).toBe('PAUSADO');
    });
});

describe('fechasDeCobro (calendario del formulario)', () => {
    it('marca los cargos existentes y los próximos, sin repetir', () => {
        expect(fechasDeCobro(base, ['2026-11-15', '2026-12-15'], 2)).toEqual([
            '2026-11-15', '2026-12-15', '2027-01-15', '2027-02-15',
        ]);
    });

    it('un servicio nuevo marca desde su primer cobro', () => {
        const regla = { fechaInicio: utc('2026-12-01'), frecuencia: 'MENSUAL' as const, venceFinDeMes: false };
        const nuevo = { ...regla, proximoVencimiento: primerCobro(regla), ultimoVencimiento: null, fechaFin: null, cobrarDesde: null, periodos: [] };
        expect(fechasDeCobro(nuevo, [], 2)).toEqual(['2026-12-01', '2027-01-01']);
    });
});

describe('inicioPeriodoActual', () => {
    const cargo = (vencimiento: string, periodo = vencimiento) => ({ periodo, vencimiento });

    it('avanza el mismo día en que empieza el período, aunque el cron todavía no haya corrido', () => {
        const s = { ...base, proximoVencimiento: utc('2026-11-15'), ultimoVencimiento: utc('2026-10-15') };
        const cargos = [cargo('2026-10-15')];
        expect(inicioPeriodoActual(s, cargos, '2026-11-14')).toBe('2026-10-15');
        expect(inicioPeriodoActual(s, cargos, '2026-11-15')).toBe('2026-11-15');
        expect(inicioPeriodoActual(s, cargos, '2027-01-20')).toBe('2027-01-15');
    });

    it('un cargo de la vieja pospago es el cobro del mes en que vence', () => {
        const cargos = [cargo('2026-11-15', '2026-10-15'), cargo('2026-12-15', '2026-11-15')];
        expect(inicioPeriodoActual(base, cargos, '2026-12-01')).toBe('2026-11-15');
        expect(inicioPeriodoActual(base, cargos, '2026-12-15')).toBe('2026-12-15');
        expect(inicioPeriodoActual(base, cargos, '2027-01-15')).toBe('2027-01-15');
    });

    it('a fin de mes: el primero empieza con el servicio y los demás, el último día', () => {
        const s = {
            ...base, fechaInicio: utc('2026-12-10'), venceFinDeMes: true,
            proximoVencimiento: utc('2027-01-31'), ultimoVencimiento: utc('2026-12-31'),
        };
        const cargos = [cargo('2026-12-31', '2026-12-10')];
        expect(inicioPeriodoActual(s, cargos, '2026-12-09')).toBeNull();
        expect(inicioPeriodoActual(s, cargos, '2027-01-30')).toBe('2026-12-10');
        expect(inicioPeriodoActual(s, cargos, '2027-01-31')).toBe('2027-01-31');
        expect(inicioPeriodoActual(s, cargos, '2027-03-01')).toBe('2027-02-28');
    });

    it('meses cortos, anual y único', () => {
        const dia31 = {
            ...base, fechaInicio: utc('2027-01-31'),
            proximoVencimiento: utc('2027-02-28'), ultimoVencimiento: utc('2027-01-31'),
        };
        expect(inicioPeriodoActual(dia31, [cargo('2027-01-31')], '2027-03-30')).toBe('2027-02-28');
        expect(inicioPeriodoActual(dia31, [cargo('2027-01-31')], '2027-03-31')).toBe('2027-03-31');

        const anual = {
            ...base, frecuencia: 'ANUAL' as const, fechaInicio: utc('2025-03-10'),
            proximoVencimiento: utc('2027-03-10'), ultimoVencimiento: utc('2026-03-10'),
        };
        const anuales = [cargo('2025-03-10'), cargo('2026-03-10')];
        expect(inicioPeriodoActual(anual, anuales, '2027-03-09')).toBe('2026-03-10');
        expect(inicioPeriodoActual(anual, anuales, '2027-03-10')).toBe('2027-03-10');

        const unico = { ...base, frecuencia: 'UNICO' as const, proximoVencimiento: null };
        expect(inicioPeriodoActual(unico, [cargo('2026-05-15')], '2026-12-01')).toBeNull();
    });

    it('reiniciado con otra fecha, ignora los períodos de antes', () => {
        const s = {
            ...base, fechaInicio: utc('2026-12-01'),
            proximoVencimiento: utc('2027-01-01'), ultimoVencimiento: utc('2026-11-20'),
        };
        expect(inicioPeriodoActual(s, [cargo('2026-11-20')], '2026-11-30')).toBeNull();
        expect(inicioPeriodoActual(s, [cargo('2026-11-20')], '2026-12-15')).toBe('2026-12-01');
    });

    it('no cambia por haber estado desactivado: la programación no se mueve', () => {
        const s = {
            ...base, proximoVencimiento: utc('2027-01-15'), ultimoVencimiento: utc('2026-12-15'),
            periodos: [{ desde: '2027-01-10', hasta: '2027-01-20' }],
        };
        expect(inicioPeriodoActual(s, [cargo('2026-12-15')], '2027-01-25')).toBe('2027-01-15');
    });
});

describe('ServicioSchema', () => {
    const datos = {
        clienteId: 'c', tipo: 'MARKETING', precio: '300.000', moneda: 'ARS', frecuencia: 'MENSUAL', fechaInicio: utc('2026-12-01'),
    };

    it('la finalización es opcional y no puede dejar al servicio sin ningún cobro', () => {
        expect(ServicioSchema.parse(datos).fechaFin).toBeNull();
        expect(ServicioSchema.parse({ ...datos, fechaFin: '2026-12-01' }).fechaFin).toBe('2026-12-01');
        expect(ServicioSchema.safeParse({ ...datos, fechaFin: '2026-11-30' }).success).toBe(false);
        expect(ServicioSchema.safeParse({ ...datos, venceFinDeMes: true, fechaFin: '2026-12-30' }).success).toBe(false);
    });
});
