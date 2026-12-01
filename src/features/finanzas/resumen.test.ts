import { describe, expect, it } from 'vitest';
import {
    agrupar,
    conversionesDelPeriodo,
    enPesos,
    periodoAnterior,
    periodoDe,
    primerosDias,
    resumir,
    serieMensual,
    sumarMeses,
    totalDe,
    variacion,
    type Movimiento,
} from './resumen';

let n = 0;
const mov = (concepto: Movimiento['concepto'], dia: string, monto: number, cambios: Partial<Movimiento> = {}): Movimiento => ({
    id: `m${++n}`, concepto, dia, monto, grupo: 'g', nombre: 'Nombre', color: null, moneda: 'ARS',
    tipoCambio: 1, cotizacionArq: false, automatico: false, tratamiento: 'NORMAL', ...cambios,
});

describe('períodos', () => {
    it('un mes cerrado se compara con el anterior completo', () => {
        expect(periodoDe('2027-02', 1, '2027-03-31')).toEqual({ desde: '2027-02-01', hasta: '2027-02-28' });
        expect(periodoAnterior('2027-02', 1, '2027-03-31')).toEqual({ desde: '2027-01-01', hasta: '2027-01-31' });
    });

    it('el mes en curso llega hasta hoy y se compara con los mismos días', () => {
        expect(periodoDe('2027-03', 1, '2027-03-10')).toEqual({ desde: '2027-03-01', hasta: '2027-03-10' });
        expect(periodoAnterior('2027-03', 1, '2027-03-10')).toEqual({ desde: '2027-02-01', hasta: '2027-02-10' });
        // Febrero no tiene día 30: se compara con el mes completo.
        expect(periodoAnterior('2027-03', 1, '2027-03-30')).toEqual({ desde: '2027-02-01', hasta: '2027-02-28' });
        // El último día el mes ya está completo.
        expect(periodoAnterior('2027-04', 1, '2027-04-30')).toEqual({ desde: '2027-03-01', hasta: '2027-03-31' });
    });

    it('varios meses, cruzando el año', () => {
        expect(periodoDe('2027-02', 3, '2027-06-01')).toEqual({ desde: '2026-12-01', hasta: '2027-02-28' });
        expect(periodoAnterior('2027-02', 3, '2027-06-01')).toEqual({ desde: '2026-09-01', hasta: '2026-11-30' });
        expect(sumarMeses('2027-01', -1)).toBe('2026-12');
    });
});

describe('resumen', () => {
    const movimientos = [
        mov('INGRESO', '2027-01-15', 1000),
        mov('INGRESO', '2027-02-10', 500),
        mov('INGRESO', '2027-02-20', 10, { moneda: 'USD', tipoCambio: 100 }),
        mov('FACTURADO', '2027-02-28', 99999),
        mov('GASTO', '2027-01-20', 50),
        mov('GASTO', '2027-02-05', 300, { automatico: true }),
        mov('GASTO', '2027-02-06', 100),
        mov('DEVOLUCION', '2027-02-07', 200),
        mov('DEVOLUCION', '2027-02-08', 5000, { tratamiento: 'CONVERSION' }),
        mov('DEVOLUCION', '2027-02-09', 40, { tratamiento: 'A_REVISAR' }),
    ];
    const primeros = primerosDias(movimientos);
    const febrero = periodoDe('2027-02', 1, '2027-06-01');

    it('no mezcla lo facturado, deja las devoluciones aparte y excluye las conversiones sin pago', () => {
        expect(resumir(movimientos, febrero, primeros)).toMatchObject({
            ingresos: { ars: 1500, usd: 10 },
            gastos: { ars: 400 },
            automaticos: { ars: 300 },
            resultado: 1100,
            devoluciones: { ars: 240 }, // incluye lo que falta revisar
            aRevisar: { ars: 40 },
            conversiones: { ars: 5000 },
            despuesDeDevoluciones: 860,
            gastosIncompletos: false,
        });
    });

    it('antes del primer gasto no hay resultado, y el primer mes se marca incompleto', () => {
        const conHistoria = [...movimientos, mov('INGRESO', '2026-12-15', 700)];
        const inicio = primerosDias(conHistoria);
        expect(resumir(conHistoria, periodoDe('2026-12', 1, '2027-06-01'), inicio)).toMatchObject({
            ingresos: { ars: 700 }, gastos: null, resultado: null, despuesDeDevoluciones: null,
        });
        expect(resumir(conHistoria, periodoDe('2027-01', 1, '2027-06-01'), inicio).gastosIncompletos).toBe(true);
        expect(resumir(conHistoria, periodoDe('2027-02', 3, '2027-06-01'), inicio).gastosIncompletos).toBe(true);
    });

    it('la suma de los meses da lo mismo que el período, y la serie no inventa meses sin datos', () => {
        const serie = serieMensual(movimientos, '2027-02', 6, '2027-02-15');
        expect(serie.map((m) => m.mes)).toEqual(['2027-01', '2027-02']);
        expect(serie[1]).toMatchObject({ enCurso: true, ingresos: { ars: 500 }, facturado: { ars: 99999 } });

        const cerrada = serieMensual(movimientos, '2027-02', 2, '2027-06-01');
        const total = resumir(movimientos, periodoDe('2027-02', 2, '2027-06-01'), primeros);
        expect(cerrada.reduce((s, m) => s + m.ingresos!.ars, 0)).toBe(total.ingresos!.ars);
        expect(cerrada.reduce((s, m) => s + m.resultado!, 0)).toBe(total.resultado);
    });

    it('las distribuciones suman lo mismo que las tarjetas, de mayor a menor', () => {
        const lista = [
            mov('GASTO', '2027-02-01', 10, { grupo: 'SOFTWARE' }),
            mov('GASTO', '2027-02-02', 30, { grupo: 'OTRO' }),
            mov('GASTO', '2027-02-03', 25, { grupo: 'SOFTWARE' }),
            mov('GASTO', '2027-03-01', 999, { grupo: 'OTRO' }),
            mov('INGRESO', '2027-02-01', 999),
        ];
        const grupos = agrupar(lista, 'GASTO', febrero);
        expect(grupos.map((g) => [g.grupo, g.total.ars])).toEqual([['SOFTWARE', 35], ['OTRO', 30]]);
        expect(grupos.reduce((s, g) => s + g.total.ars, 0)).toBe(resumir(lista, febrero, primerosDias(lista)).gastos!.ars);
    });
});

describe('monedas', () => {
    it('sin cotización, los dólares quedan afuera y se informan', () => {
        const sinCotizacion = mov('GASTO', '2027-02-01', 5, { moneda: 'USD', tipoCambio: null });
        expect(totalDe([mov('GASTO', '2027-02-01', 100), sinCotizacion])).toEqual({ ars: 100, usd: 0, usdSinConvertir: 5 });
        expect(conversionesDelPeriodo([sinCotizacion], { desde: '2027-02-01', hasta: '2027-02-28' })).toEqual([sinCotizacion]);
        expect(enPesos({ ARS: 100, USD: 2 }, null)).toBeNull();
        expect(enPesos({ ARS: 100, USD: 0 }, null)).toBe(100);
        expect(enPesos({ ARS: 100, USD: 2 }, 1500)).toBe(3100);
    });

    it('la variación sólo existe si hay con qué comparar', () => {
        expect(variacion(150, 100)).toBe(50);
        expect(variacion(-50, -100)).toBe(50);
        expect([variacion(1, 0), variacion(null, 1), variacion(1, undefined)]).toEqual([null, null, null]);
    });
});
