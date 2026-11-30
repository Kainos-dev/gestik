import { describe, expect, it } from 'vitest';
import { CalendarioServicio, estadoEfectivo, fechasDeCobro, proximoCobroSinCargo, seReactiva } from '@/features/services/calendario';
import { puedeQuitarse } from '@/features/cargos/services';
import { cobrosProyectadosEnMes } from '@/features/dashboard/proyeccion';
import { desactivadoEn, errorAlDesactivar, errorAlReactivar, periodosAlReactivar, type Vigencia } from './periodos';

const dia = (fecha: string) => new Date(`${fecha}T00:00:00Z`);
const texto = (fecha: Date | null) => fecha?.toISOString().slice(0, 10) ?? null;
const hoy = '2027-02-10';
const abierto = [{ desde: '2027-01-15', hasta: null }];
const cerrado = [{ desde: '2027-01-15', hasta: '2027-03-01' }];

describe('servicio que se cobra los días 1, desactivado del 15/1 al 28/2', () => {
    const servicio: CalendarioServicio = {
        fechaInicio: dia('2026-12-01'),
        frecuencia: 'MENSUAL',
        venceFinDeMes: false,
        proximoVencimiento: dia('2027-02-01'),
        ultimoVencimiento: dia('2027-01-01'),
        fechaFin: null,
        cobrarDesde: null,
        periodos: cerrado,
    };
    const proyeccion = (s: CalendarioServicio, mes: string) => cobrosProyectadosEnMes(s, dia(mes)).map(texto);

    it('no cobra febrero y vuelve a cobrar el 1/3', () => {
        expect(texto(proximoCobroSinCargo(servicio))).toBe('2027-03-01');
        expect(proyeccion(servicio, '2027-02-01')).toEqual([]);
        expect(proyeccion(servicio, '2027-03-01')).toEqual(['2027-03-01']);
        expect(fechasDeCobro(servicio, [], 2)).toEqual(['2027-03-01', '2027-04-01']);
    });

    it('si se reactiva otro día conserva el día 1', () => {
        expect(texto(proximoCobroSinCargo({ ...servicio, periodos: [{ desde: '2027-01-15', hasta: '2027-03-02' }] })))
            .toBe('2027-04-01');
    });

    it('sin reactivar no genera nada, pero sí lo anterior a la desactivación que faltaba', () => {
        expect(proximoCobroSinCargo({ ...servicio, periodos: abierto })).toBeNull();
        expect(proyeccion({ ...servicio, periodos: abierto }, '2028-01-01')).toEqual([]);
        const atrasado = {
            ...servicio, periodos: abierto, proximoVencimiento: dia('2027-01-01'), ultimoVencimiento: dia('2026-12-01'),
        };
        expect(texto(proximoCobroSinCargo(atrasado))).toBe('2027-01-01');
    });

    it('la proyección saltea una desactivación del medio aunque el próximo cobro sea anterior', () => {
        const antes = { ...servicio, proximoVencimiento: dia('2027-01-01'), ultimoVencimiento: dia('2026-12-01') };
        expect(['2027-01-01', '2027-02-01', '2027-03-01'].map((mes) => proyeccion(antes, mes)))
            .toEqual([['2027-01-01'], [], ['2027-03-01']]);
    });

    it('respeta la finalización y saltea también los anuales', () => {
        expect(proximoCobroSinCargo({ ...servicio, fechaFin: '2027-02-28' })).toBeNull();
        expect(texto(proximoCobroSinCargo({ ...servicio, frecuencia: 'ANUAL' }))).toBe('2028-02-01');
    });
});

describe('estado que se muestra', () => {
    it('el día de la reactivación ya está activo', () => {
        expect(desactivadoEn(cerrado, '2027-01-14')).toBe(false);
        expect(desactivadoEn(cerrado, '2027-01-15')).toBe(true);
        expect(desactivadoEn(cerrado, '2027-02-28')).toBe(true);
        expect(desactivadoEn(cerrado, '2027-03-01')).toBe(false);
        expect(desactivadoEn([{ desde: hoy, hasta: hoy }], hoy)).toBe(false);
    });

    it('desactivado y finalizado son cosas distintas', () => {
        expect(estadoEfectivo('ACTIVO', null, hoy, abierto)).toBe('PAUSADO');
        expect(estadoEfectivo('ACTIVO', null, '2027-03-01', cerrado)).toBe('ACTIVO');
        expect(estadoEfectivo('ACTIVO', '2027-02-09', hoy, abierto)).toBe('FINALIZADO');
        expect(estadoEfectivo('FINALIZADO', null, hoy, abierto)).toBe('FINALIZADO');
        // Extender la finalización de uno desactivado no lo reactiva.
        const fin = { estado: 'ACTIVO', fechaFin: '2027-02-09', periodos: abierto } as const;
        expect(seReactiva(fin, { ...fin, fechaFin: null }, hoy)).toBe(false);
    });
});

describe('validaciones', () => {
    const activo: Vigencia = { estado: 'ACTIVO', estadoEfectivo: 'ACTIVO', fechaFin: null, periodos: [] };
    const desactivado: Vigencia = { ...activo, estadoEfectivo: 'PAUSADO', periodos: abierto };

    it('desactivar: sólo si está activo, hasta hoy y sin superponerse con otra', () => {
        expect(errorAlDesactivar(activo, hoy, hoy)).toBeNull();
        expect(errorAlDesactivar(activo, '2027-02-11', hoy)).toContain('posterior a hoy');
        expect(errorAlDesactivar(activo, '2027-02-30', hoy)).toContain('válida');
        expect(errorAlDesactivar(desactivado, hoy, hoy)).toContain('activo');
        const reactivado = { ...activo, periodos: [{ desde: '2027-01-15', hasta: '2027-02-05' }] };
        expect(errorAlDesactivar(reactivado, '2027-02-04', hoy)).not.toBeNull();
        expect(errorAlDesactivar(reactivado, '2027-02-05', hoy)).toBeNull();
    });

    it('reactivar: desde la desactivación, incluso a futuro, y se puede cambiar si todavía no llegó', () => {
        expect(errorAlReactivar(desactivado, '2027-01-14', hoy)).not.toBeNull();
        expect(errorAlReactivar(desactivado, '2027-01-15', hoy)).toBeNull();
        expect(errorAlReactivar({ ...desactivado, periodos: cerrado }, '2027-04-01', hoy)).toBeNull();
        expect(errorAlReactivar(activo, hoy, hoy)).toContain('activo');
    });

    it('reactivar nunca pasa por encima de la fecha de finalización', () => {
        expect(errorAlReactivar({ ...desactivado, fechaFin: '2027-02-28' }, '2027-02-28', hoy)).toBeNull();
        expect(errorAlReactivar({ ...desactivado, fechaFin: '2027-02-28' }, '2027-03-01', hoy)).toContain('finalización');
        expect(errorAlReactivar({ ...desactivado, estadoEfectivo: 'FINALIZADO', fechaFin: '2027-02-09' }, '2027-02-01', hoy))
            .toContain('finalización');
    });

    it('pausado o finalizado a mano, sin período: sólo desde hoy y sin generar lo atrasado', () => {
        const aMano: Vigencia = { ...activo, estado: 'PAUSADO', estadoEfectivo: 'PAUSADO' };
        expect(errorAlReactivar(aMano, '2027-02-09', hoy)).not.toBeNull();
        expect(errorAlReactivar(aMano, hoy, hoy)).toBeNull();
        expect(periodosAlReactivar([], '2027-03-01', hoy, '2026-12-31')).toEqual([{ desde: '2026-12-31', hasta: '2027-03-01' }]);
        // Con el próximo pendiente a futuro sigue desactivado desde hoy hasta esa fecha.
        expect(periodosAlReactivar([], '2027-03-01', hoy, '2027-05-01')).toEqual([{ desde: hoy, hasta: '2027-03-01' }]);
    });

    it('reactivar cierra el período en curso y conserva los anteriores', () => {
        const viejo = { desde: '2026-06-01', hasta: '2026-07-01' };
        expect(periodosAlReactivar([viejo, ...abierto], '2027-02-15', hoy, null))
            .toEqual([viejo, { desde: '2027-01-15', hasta: '2027-02-15' }]);
    });
});

describe('puedeQuitarse con períodos', () => {
    const quitar = (vencimiento: string, cambios = {}) =>
        puedeQuitarse({
            vencimiento: dia(vencimiento), montoCubierto: 0, esUltimo: true,
            servicioEstado: 'ACTIVO', servicioFechaFin: null, servicioPeriodos: abierto, ...cambios,
        }, hoy);

    it('un cargo del período desactivado, por vencer o vencido este mes, pero nunca uno con pagos', () => {
        expect(quitar('2027-03-01')).toBe(true);
        expect(quitar('2027-02-01')).toBe(true);
        expect(quitar('2027-01-20')).toBe(false); // mes ya cerrado
        expect(quitar('2027-02-01', { montoCubierto: 1 })).toBe(false);
        expect(quitar('2027-02-01', { esUltimo: false })).toBe(false);
    });

    it('un cargo de fuera del período no se puede quitar', () => {
        expect(quitar('2027-03-01', { servicioPeriodos: cerrado })).toBe(false);
        expect(quitar('2027-02-15', { servicioPeriodos: [] })).toBe(false);
    });
});
