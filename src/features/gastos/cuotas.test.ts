import { describe, expect, it } from 'vitest';
import { fechasDeCuotas, importeCuota, montoDelPago, numeroDeCuota } from './cuotas';

const dia = (fecha: string) => new Date(`${fecha}T00:00:00Z`);
const importes = (total: number, cuotas: number) =>
    Array.from({ length: cuotas }, (_, i) => importeCuota(total, cuotas, i + 1));

describe('importeCuota', () => {
    it('división exacta: $600.000 en 6', () => {
        expect(importes(600000, 6)).toEqual(Array(6).fill(100000));
    });

    it('los centavos que sobran van a las primeras cuotas', () => {
        expect(importes(100, 3)).toEqual([33.34, 33.33, 33.33]);
        expect(importes(0.05, 3)).toEqual([0.02, 0.02, 0.01]);
    });

    it('la suma siempre da exactamente el total', () => {
        for (const total of [0.5, 99.99, 1000.01, 66700, 123456.78, 9999999999.99]) {
            for (const cuotas of [2, 3, 6, 7, 12, 18, 24, 50]) {
                const centavos = importes(total, cuotas).reduce((suma, importe) => suma + Math.round(importe * 100), 0);
                expect(centavos).toBe(Math.round(total * 100));
            }
        }
    });
});

describe('fechas y números de cuota', () => {
    it('una por mes: del 10/12/2026 al 10/05/2027', () => {
        expect(fechasDeCuotas(dia('2026-12-10'), 6)).toEqual([
            '2026-12-10', '2027-01-10', '2027-02-10', '2027-03-10', '2027-04-10', '2027-05-10',
        ]);
    });

    it('desde un 31 usa el último día de los meses cortos y vuelve al 31, sin perder el número', () => {
        const fechas = fechasDeCuotas(dia('2027-12-31'), 4);
        expect(fechas).toEqual(['2027-12-31', '2028-01-31', '2028-02-29', '2028-03-31']);
        expect(fechas.map((fecha) => numeroDeCuota(dia('2027-12-31'), dia(fecha)))).toEqual([1, 2, 3, 4]);
    });

    it('montoDelPago: la cuota de ese mes, o el monto de siempre si no es un plan', () => {
        const plan = { monto: 33.33, montoTotal: 100, cuotas: 3, fechaInicio: dia('2026-12-10') };
        expect(montoDelPago(plan, dia('2026-12-10'))).toBe(33.34);
        expect(montoDelPago(plan, dia('2027-02-10'))).toBe(33.33);
        expect(montoDelPago({ ...plan, monto: 500, montoTotal: null, cuotas: null }, dia('2026-12-10'))).toBe(500);
    });
});
