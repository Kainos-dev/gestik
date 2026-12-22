import { describe, expect, it } from 'vitest';
import { calcularCalendario, cubrirCuotas, resumirIngreso, validarImporteDeCobro } from './services';

describe('calcularCalendario', () => {
    it('sin vencimiento no tiene cuotas', () => {
        expect(calcularCalendario('SIN_VENCIMIENTO', 5000, {})).toEqual([]);
    });

    it('pago único: una cuota por el total en su fecha', () => {
        expect(calcularCalendario('PAGO_UNICO', 1234.5, { fechaVencimiento: '2027-02-10' })).toEqual([
            { numero: 1, fecha: '2027-02-10', monto: 1234.5 },
        ]);
    });

    it('12 cuotas mensuales: la suma da exactamente el total y los centavos sobrantes van a las primeras', () => {
        const cuotas = calcularCalendario('CUOTAS', 1000000.01, { cuotas: 12, fechaPrimeraCuota: '2027-01-15' });
        expect(cuotas).toHaveLength(12);
        const suma = cuotas.reduce((s, c) => s + Math.round(c.monto * 100), 0);
        expect(suma).toBe(100000001);
        expect(cuotas[0].monto).toBeGreaterThanOrEqual(cuotas[11].monto);
        expect(cuotas[0].fecha).toBe('2027-01-15');
        expect(cuotas[11].fecha).toBe('2027-12-15'); // última cuota calculada sola
    });

    it('100 en 3 cuotas: 33,34 + 33,33 + 33,33', () => {
        const cuotas = calcularCalendario('CUOTAS', 100, { cuotas: 3, fechaPrimeraCuota: '2027-03-01' });
        expect(cuotas.map((c) => c.monto)).toEqual([33.34, 33.33, 33.33]);
    });

    it('meses cortos: 31/01 → 28/02 → 31/03 (recupera el día)', () => {
        const fechas = calcularCalendario('CUOTAS', 300, { cuotas: 4, fechaPrimeraCuota: '2027-01-31' }).map((c) => c.fecha);
        expect(fechas).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
    });

    it('29/02 en año bisiesto vuelve a 29/02 el próximo bisiesto', () => {
        const fechas = calcularCalendario('CUOTAS', 1200, { cuotas: 13, fechaPrimeraCuota: '2028-02-29' }).map((c) => c.fecha);
        expect(fechas[1]).toBe('2028-03-29');
        expect(fechas[12]).toBe('2029-02-28');
    });
});

describe('cubrirCuotas (cascada de cobros)', () => {
    it('un cobro parcial cubre la primera cuota a medias', () => {
        expect(cubrirCuotas([100, 100, 100], 40)).toEqual([40, 0, 0]);
    });
    it('un cobro anticipado cubre las que vienen', () => {
        expect(cubrirCuotas([100, 100, 100], 250)).toEqual([100, 100, 50]);
    });
    it('no hay errores de redondeo con centavos', () => {
        expect(cubrirCuotas([33.34, 33.33, 33.33], 66.67)).toEqual([33.34, 33.33, 0]);
    });
    it('sin cobros no cubre nada', () => {
        expect(cubrirCuotas([10, 10], 0)).toEqual([0, 0]);
    });
});

describe('resumirIngreso', () => {
    const cuota = (fecha: string, monto: number, cubierto: number) => ({ fecha, cubierto, restante: monto - cubierto });

    it('sin vencimiento nunca está vencido, aunque pase el tiempo', () => {
        const r = resumirIngreso({ montoTotal: 500, modalidad: 'SIN_VENCIMIENTO', anulado: false }, [], 200, '2030-01-01');
        expect(r).toMatchObject({ estado: 'PARCIAL', restante: 300, proximoVencimiento: null });
    });
    it('una cuota con saldo y fecha pasada lo deja vencido', () => {
        const r = resumirIngreso(
            { montoTotal: 200, modalidad: 'CUOTAS', anulado: false },
            [cuota('2027-01-10', 100, 100), cuota('2027-02-10', 100, 0)], 100, '2027-02-11'
        );
        expect(r).toMatchObject({ estado: 'VENCIDO', proximoVencimiento: '2027-02-10', cuotasCobradas: 1, cuotasTotales: 2 });
    });
    it('el día del vencimiento todavía no está vencido', () => {
        const r = resumirIngreso({ montoTotal: 100, modalidad: 'PAGO_UNICO', anulado: false }, [cuota('2027-02-10', 100, 0)], 0, '2027-02-10');
        expect(r.estado).toBe('PENDIENTE');
    });
    it('saldado cuando se cobró todo', () => {
        const r = resumirIngreso({ montoTotal: 100, modalidad: 'PAGO_UNICO', anulado: false }, [cuota('2020-01-01', 100, 100)], 100, '2027-01-01');
        expect(r).toMatchObject({ estado: 'SALDADO', restante: 0, proximoVencimiento: null });
    });
    it('anulado', () => {
        expect(resumirIngreso({ montoTotal: 100, modalidad: 'SIN_VENCIMIENTO', anulado: true }, [], 0).estado).toBe('ANULADO');
    });
});

describe('validarImporteDeCobro', () => {
    it('rechaza 0 y lo que supera el restante', () => {
        expect(validarImporteDeCobro(0, 100).ok).toBe(false);
        expect(validarImporteDeCobro(100.01, 100).ok).toBe(false);
    });
    it('acepta el total pendiente exacto', () => {
        expect(validarImporteDeCobro(100, 100).ok).toBe(true);
        expect(validarImporteDeCobro(0.01, 100).ok).toBe(true);
    });
});

describe('equivalenteEnMonedaDelIngreso', () => {
    it('convierte pesos a dólares con la cotización y redondea al centavo', async () => {
        const { equivalenteEnMonedaDelIngreso } = await import('./services');
        expect(equivalenteEnMonedaDelIngreso(150000, 1500, 500)).toBe(100);
        expect(equivalenteEnMonedaDelIngreso(100000, 1500, 500)).toBe(66.67);
    });
    it('ajusta un centavo de redondeo al completar el total, pero no más', async () => {
        const { equivalenteEnMonedaDelIngreso } = await import('./services');
        expect(equivalenteEnMonedaDelIngreso(10000.5, 1500, 6.67)).toBe(6.67);
        expect(equivalenteEnMonedaDelIngreso(15000, 1500, 9)).toBe(10); // pasa por más de un centavo: lo rechaza la validación
    });
    it('rechaza importes o cotizaciones inválidos', async () => {
        const { equivalenteEnMonedaDelIngreso } = await import('./services');
        expect(equivalenteEnMonedaDelIngreso(0, 1500, 10)).toBeNull();
        expect(equivalenteEnMonedaDelIngreso(100, 0, 10)).toBeNull();
        expect(equivalenteEnMonedaDelIngreso(1, 1500, 10)).toBeNull();
    });
});
