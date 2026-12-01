// src/features/deudas/services.ts
import { MONEDAS, Moneda } from '@/lib/moneda';
import { EstadoDeuda } from './types';

/**
 * Cuánto falta reponer, separado por moneda (nunca se convierte ni se
 * mezcla ARS con USD). Sólo suma deudas no eliminadas, cada una por lo que
 * le falta (montoTotal − montoRepuesto, mínimo 0): una saldada aporta 0 y una
 * sobrepagada no compensa a otra — mismo criterio que total_pendiente en
 * getTotalesDeudas (deudas/queries.ts).
 */
export function calcularPendientePorMoneda(
    deudas: { montoTotal: number; montoRepuesto: number; moneda: Moneda; eliminadaAt: Date | null }[]
): Record<Moneda, number> {
    const pendiente = Object.fromEntries(MONEDAS.map((m) => [m, 0])) as Record<Moneda, number>;
    for (const d of deudas) {
        if (d.eliminadaAt !== null) continue;
        pendiente[d.moneda] += Math.max(0, d.montoTotal - d.montoRepuesto);
    }
    // Redondeo a centavos para que la suma de decimales no muestre 0,000001.
    for (const m of MONEDAS) pendiente[m] = Math.round(pendiente[m] * 100) / 100;
    return pendiente;
}

/**
 * Estado calculado (no persistido) a partir de cuánto se repuso de una
 * deuda — mismo criterio que calcularEstadoCargo en cargos/services.ts.
 */
export function calcularEstadoDeuda(montoTotal: number, montoRepuesto: number): EstadoDeuda {
    return montoRepuesto >= montoTotal ? 'SALDADA' : 'ACTIVA';
}

/**
 * Convierte lo efectivamente pagado (montoPagado, en monedaPago) al monto
 * que se acredita a la deuda (en monedaDeuda). Si coinciden, no hay
 * conversión. Si no, tipoCambio se interpreta siempre como "cuántos ARS
 * vale 1 USD" (así es como se piensa el dólar en Argentina, sin importar
 * en qué dirección se esté convirtiendo).
 */
export function calcularMontoReposicion(
    montoPagado: number,
    monedaPago: Moneda,
    monedaDeuda: Moneda,
    tipoCambio: number | null | undefined
): number {
    if (monedaPago === monedaDeuda) return montoPagado;

    if (!tipoCambio) {
        throw new Error('Falta el tipo de cambio para convertir la reposición');
    }

    if (monedaDeuda === 'USD' && monedaPago === 'ARS') return montoPagado / tipoCambio;
    if (monedaDeuda === 'ARS' && monedaPago === 'USD') return montoPagado * tipoCambio;

    return montoPagado;
}
// Reposiciones usadas para simular el traslado de saldo de noviembre de 2026.
// Protegerlas incluso en bases donde la corrección aún no se haya aplicado.
// Gestión General no las cuenta como devoluciones: no salió plata.
export const REPOSICIONES_DE_CONVERSION = [
    'c0aba612-f549-415b-823a-adf1732bc3d2',
    'cf193f2b-b34f-4e8c-b6ac-dbbd7e466682',
    'b919fafe-c9c7-49eb-8c40-0d42012fd754',
];

// Devoluciones que podrían corresponder a gastos fijos ya registrados (así
// estarían contadas dos veces), sin confirmar. Gestión General las sigue
// contando y lo aclara. Al confirmar cada una: si está repetida hay que
// excluirla del cálculo; si no, sacarla de esta lista.
export const REPOSICIONES_A_REVISAR = [
    'a3660dce-c6bb-4eb7-bbd0-3bc14cad9b6c',
    '7625e3a9-5646-464f-81ca-233ee864560a',
    '429e9469-d73b-4a72-813b-327c917cdae8',
];
