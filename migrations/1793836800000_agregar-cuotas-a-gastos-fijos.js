/**
 * Gastos fijos que se pagan en una cantidad determinada de cuotas mensuales.
 *
 * - gastos_fijos.cuotas y monto_total: NULL en un gasto fijo común. En un plan,
 *   fecha_inicio es la primera cuota y fecha_fin la última.
 * - gastos.numero_cuota: qué cuota es ese gasto. El índice único impide
 *   registrar dos veces la misma.
 *
 * Todas las columnas aceptan NULL: no modifica ninguna fila existente.
 *
 * @type {import('node-pg-migrate').ColumnDefinitions | undefined}
 */
export const shorthands = undefined;

/** @param pgm {import('node-pg-migrate').MigrationBuilder} */
export const up = (pgm) => {
    pgm.addColumns('gastos_fijos', {
        cuotas: { type: 'integer' },
        monto_total: { type: 'numeric(12,2)' },
    });
    pgm.addConstraint('gastos_fijos', 'gastos_fijos_plan_de_cuotas', {
        check: `num_nonnulls(cuotas, monto_total) = 0
             OR (num_nonnulls(cuotas, monto_total, fecha_fin) = 3
                 AND cuotas BETWEEN 2 AND 120 AND monto_total * 100 >= cuotas AND frecuencia = 'MENSUAL')`,
    });
    pgm.addColumns('gastos', { numero_cuota: { type: 'integer', check: 'numero_cuota > 0' } });
    pgm.createIndex('gastos', ['gasto_fijo_id', 'numero_cuota'], {
        name: 'gastos_cuota_unica',
        unique: true,
        where: 'numero_cuota IS NOT NULL',
    });
};

/**
 * OJO: bajar esta migración pierde los planes y el número de cada cuota (los
 * gastos ya registrados quedan).
 *
 * @param pgm {import('node-pg-migrate').MigrationBuilder}
 */
export const down = (pgm) => {
    pgm.dropIndex('gastos', ['gasto_fijo_id', 'numero_cuota'], { name: 'gastos_cuota_unica' });
    pgm.dropColumns('gastos', ['numero_cuota']);
    pgm.dropConstraint('gastos_fijos', 'gastos_fijos_plan_de_cuotas');
    pgm.dropColumns('gastos_fijos', ['cuotas', 'monto_total']);
};
