import { formatCurrency } from '@/lib/moneda';
import type { PorMoneda } from '../resumen';

// Se distinguen entre sí también con daltonismo, sobre el fondo de las tarjetas.
// Valores fijos: las variables CSS no siempre se resuelven dentro de un SVG.
export const COLORES = { ingresos: '#199e70', gastos: '#fe3d12', devoluciones: '#9085e9' } as const;

const MESES = [
    'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
    'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre',
];

/** "2026-11" → "Noviembre 2026" o, corto, "Nov 26". */
export function nombreMes(mes: string, formato: 'largo' | 'corto' = 'largo'): string {
    const [anio, numero] = mes.split('-');
    const nombre = MESES[Number(numero) - 1];
    return formato === 'largo' ? `${nombre} ${anio}` : `${nombre.slice(0, 3)} ${anio.slice(2)}`;
}

/** Pesos sin centavos, para leer rápido. Las cotizaciones sí los muestran. */
export function pesos(valor: number): string {
    return formatCurrency(Math.round(valor), 'ARS');
}

/** "$ 100 + US$ 20", sin convertir. Las monedas en cero no se muestran. */
export function textoPorMoneda({ ARS, USD }: PorMoneda): string {
    if (USD === 0) return formatCurrency(ARS, 'ARS');
    if (ARS === 0) return formatCurrency(USD, 'USD');
    return `${formatCurrency(ARS, 'ARS')} + ${formatCurrency(USD, 'USD')}`;
}
