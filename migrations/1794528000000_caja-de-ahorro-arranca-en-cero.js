/**
 * Caja de Ahorro (cuenta 'AHORRO') arranca en cero, en pesos, con su propio
 * saldo e historial. No toma nada de Efectivo ('CAJA_AHORRO'): ningún
 * movimiento existente cambia de cuenta.
 */
export const shorthands = undefined;

export const up = (pgm) => {
    pgm.sql(`
        INSERT INTO movimientos_cuenta (tipo, fecha, monto, descripcion, cuenta, moneda)
        SELECT 'SALDO_INICIAL', DATE '2026-01-01', 0, 'Saldo inicial', 'AHORRO', 'ARS'
        WHERE NOT EXISTS (SELECT 1 FROM movimientos_cuenta WHERE tipo = 'SALDO_INICIAL' AND cuenta = 'AHORRO')
    `);
    pgm.sql(`ALTER TABLE ajustes_saldo DROP CONSTRAINT IF EXISTS ajustes_saldo_cuenta_check`);
    pgm.sql(`ALTER TABLE ajustes_saldo ADD CONSTRAINT ajustes_saldo_cuenta_check
             CHECK (cuenta IN ('CUENTA'::origen_fondos, 'CAJA_AHORRO'::origen_fondos, 'ARQ'::origen_fondos, 'AHORRO'::origen_fondos))`);
};

export const down = (pgm) => {
    pgm.sql(`ALTER TABLE ajustes_saldo DROP CONSTRAINT IF EXISTS ajustes_saldo_cuenta_check`);
    pgm.sql(`ALTER TABLE ajustes_saldo ADD CONSTRAINT ajustes_saldo_cuenta_check
             CHECK (cuenta IN ('CUENTA'::origen_fondos, 'CAJA_AHORRO'::origen_fondos, 'ARQ'::origen_fondos))`);
    // Sólo se puede bajar si la cuenta nueva no tiene nada más que su saldo inicial en cero.
    pgm.sql(`DELETE FROM movimientos_cuenta WHERE cuenta = 'AHORRO' AND tipo = 'SALDO_INICIAL' AND monto = 0`);
};
