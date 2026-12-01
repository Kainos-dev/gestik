/**
 * De dónde sale un gasto en dólares pagado con ARQ, que convierte los pesos
 * que hagan falta en el momento de pagar. El gasto sigue siendo uno solo, en
 * dólares ("monto"), y estas columnas dicen qué saldos baja:
 *
 * - arq_usdc: la parte que sale de los USDC (puede ser 0).
 * - arq_ars: los pesos que cubren el resto, (monto − arq_usdc) × arq_cotizacion.
 * - arq_cotizacion y arq_cotizacion_at: dólar cripto venta usado y cuándo lo
 *   publicó la fuente.
 *
 * Es una conversión ESTIMADA: Gestik no consulta los movimientos de ARQ. Con
 * las cuatro en NULL no hubo conversión: un gasto en dólares de ARQ baja sólo
 * USDC, como hasta ahora. No modifica ninguna fila existente ni ningún saldo.
 *
 * @type {import('node-pg-migrate').ColumnDefinitions | undefined}
 */
export const shorthands = undefined;

/** @param pgm {import('node-pg-migrate').MigrationBuilder} */
export const up = (pgm) => {
    pgm.addColumns('gastos', {
        arq_usdc: { type: 'numeric(18,6)' },
        arq_ars: { type: 'numeric(14,2)' },
        arq_cotizacion: { type: 'numeric(14,4)' },
        arq_cotizacion_at: { type: 'timestamptz' },
    });
    // Los pesos siempre salen de la cuenta: la base no admite bajar, además de
    // los pesos, los USDC por la misma parte.
    pgm.addConstraint('gastos', 'gastos_conversion_arq', {
        check: `num_nonnulls(arq_usdc, arq_ars, arq_cotizacion, arq_cotizacion_at) = 0
             OR (num_nonnulls(arq_usdc, arq_ars, arq_cotizacion, arq_cotizacion_at, origen_fondos) = 5
                 AND origen_fondos = 'ARQ' AND moneda = 'USD'
                 AND arq_usdc >= 0 AND arq_usdc < monto AND arq_cotizacion > 0 AND arq_ars > 0
                 AND arq_ars = ROUND((monto - arq_usdc) * arq_cotizacion, 2))`,
    });
};

/**
 * Sólo se puede bajar si no hay conversiones: sin estas columnas, esos gastos
 * volverían a bajar USDC en lugar de pesos y cambiarían los saldos.
 *
 * @param pgm {import('node-pg-migrate').MigrationBuilder}
 */
export const down = (pgm) => {
    pgm.sql(`DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM gastos WHERE arq_ars IS NOT NULL)
           OR EXISTS (SELECT 1 FROM registros_anulados WHERE tabla = 'gastos' AND datos->>'arq_ars' IS NOT NULL) THEN
            RAISE EXCEPTION 'Hay gastos con conversión de ARQ: volver atrás cambiaría los saldos';
        END IF;
    END $$`);
    pgm.dropConstraint('gastos', 'gastos_conversion_arq');
    pgm.dropColumns('gastos', ['arq_usdc', 'arq_ars', 'arq_cotizacion', 'arq_cotizacion_at']);
};
