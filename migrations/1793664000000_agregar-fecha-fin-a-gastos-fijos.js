/**
 * Fecha de finalización opcional de un gasto fijo: último día (inclusive) en
 * que puede generar un pago. Es un date, no un timestamp: no depende de
 * ninguna zona horaria. Sólo agrega una columna que acepta NULL; no modifica
 * ninguna fila existente.
 *
 * @type {import('node-pg-migrate').ColumnDefinitions | undefined}
 */
export const shorthands = undefined;

/**
 * @param pgm {import('node-pg-migrate').MigrationBuilder}
 */
export const up = (pgm) => {
    pgm.addColumns('gastos_fijos', { fecha_fin: { type: 'date' } });
};

/**
 * @param pgm {import('node-pg-migrate').MigrationBuilder}
 */
export const down = (pgm) => {
    pgm.dropColumns('gastos_fijos', ['fecha_fin']);
};
