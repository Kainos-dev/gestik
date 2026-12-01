import { afterEach, describe, expect, it, vi } from 'vitest';
import { inicioPeriodoDelCargo } from '@/features/services/calendario';
import { calcularEstadoCargo, calcularEstadoPagoServicio, restanteDeCargo } from './services';

const cargo = (vencimiento: string, montoCubierto = 0) => ({
    monto: 1000,
    montoCubierto,
    vencimiento: new Date(`${vencimiento}T00:00:00Z`),
});
const HOY = '2026-12-01';

describe('restanteDeCargo', () => {
    it.each([
        ['sin cobros', 300000, 0, 300000],
        ['parcial', 300000, 100000, 200000],
        ['cobrado completo', 300000, 300000, 0],
        ['en dólares, con centavos', 242, 154.63, 87.37],
        ['sin arrastrar decimales', 0.3, 0.1, 0.2],
        ['cubierto de más: nunca negativo', 100, 150, 0],
    ])('%s', (_, monto, montoCubierto, esperado) => {
        expect(restanteDeCargo({ monto, montoCubierto })).toBe(esperado);
    });
});

describe('inicio del período propio de cada cargo', () => {
    it.each([
        ['cobra el día que empieza', '2026-12-01', '2026-12-01', '2026-12-01'],
        ['primero de uno a fin de mes', '2026-10-15', '2026-10-31', '2026-10-15'],
        ['vieja pospago: es el cobro del mes en que vence', '2026-11-01', '2026-12-01', '2026-12-01'],
    ])('%s', (_, periodo, vencimiento, esperado) => {
        expect(inicioPeriodoDelCargo({ periodo, vencimiento })).toBe(esperado);
    });
});

describe('calcularEstadoPagoServicio', () => {
    it('atrasado con un solo cargo vencido sin cobrar, aunque sea en parte', () => {
        expect(calcularEstadoPagoServicio([cargo('2026-11-30')], HOY)).toBe('ATRASADO');
        expect(calcularEstadoPagoServicio([cargo('2026-10-31', 999.99), cargo('2026-12-31')], HOY)).toBe('ATRASADO');
        expect(calcularEstadoPagoServicio([cargo('2026-10-31', 1000), cargo('2026-11-30')], HOY)).toBe('ATRASADO');
    });

    it('al día sin cargos, con todo cobrado o con pendientes que no vencieron (hoy incluido)', () => {
        expect(calcularEstadoPagoServicio([], HOY)).toBe('AL_DIA');
        expect(calcularEstadoPagoServicio([cargo('2026-11-30', 1000)], HOY)).toBe('AL_DIA');
        expect(calcularEstadoPagoServicio([cargo('2026-12-01'), cargo('2026-12-15', 500)], HOY)).toBe('AL_DIA');
    });
});

describe('calcularEstadoCargo', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it('lo que vence hoy recién está vencido al pasar el día en Argentina, no en UTC', () => {
        const { monto, montoCubierto, vencimiento } = cargo('2026-12-01');
        vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-02T02:59:00Z') });
        expect(calcularEstadoCargo(monto, montoCubierto, vencimiento)).toBe('PENDIENTE');
        vi.setSystemTime(new Date('2026-12-02T03:00:00Z'));
        expect(calcularEstadoCargo(monto, montoCubierto, vencimiento)).toBe('VENCIDO');
    });
});
