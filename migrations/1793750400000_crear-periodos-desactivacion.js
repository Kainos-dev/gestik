/**
 * Períodos en los que un servicio o un gasto fijo estuvo desactivado.
 *
 * - desde: primer día desactivado.
 * - hasta: día de la reactivación, que ya es un día activo (NULL = sigue
 *   desactivado). Puede ser futuro. Si es igual a "desde", el período es vacío.
 *
 * Ninguna obligación con fecha en [desde, hasta) se genera ni se proyecta. Son
 * date, sin hora ni zona horaria. Sólo crea una tabla vacía: no modifica
 * ninguna fila ni el estado de ningún servicio o gasto fijo.
 *
 * @type {import('node-pg-migrate').ColumnDefinitions | undefined}
 */
export const shorthands = undefined;

/** @param pgm {import('node-pg-migrate').MigrationBuilder} */
export const up = (pgm) => {
    pgm.createTable('periodos_desactivacion', {
        id: { type: 'text', primaryKey: true, default: pgm.func('gen_random_uuid()') },
        servicio_id: { type: 'text', references: 'servicios', onDelete: 'CASCADE' },
        gasto_fijo_id: { type: 'text', references: 'gastos_fijos', onDelete: 'CASCADE' },
        desde: { type: 'date', notNull: true },
        hasta: { type: 'date' },
        created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
        updated_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
    });
    pgm.addConstraint('periodos_desactivacion', 'periodos_desactivacion_un_duenio', {
        check: 'num_nonnulls(servicio_id, gasto_fijo_id) = 1',
    });
    pgm.addConstraint('periodos_desactivacion', 'periodos_desactivacion_orden', { check: 'hasta >= desde' });
    // Como mucho un período sin reactivar por servicio o gasto fijo.
    for (const columna of ['servicio_id', 'gasto_fijo_id']) {
        pgm.createIndex('periodos_desactivacion', columna);
        pgm.createIndex('periodos_desactivacion', columna, {
            name: `periodos_desactivacion_abierto_${columna}`,
            unique: true,
            where: 'hasta IS NULL',
        });
    }
};

/**
 * OJO: bajar esta migración pierde las desactivaciones, y lo que estaba
 * desactivado vuelve a generar cargos o gastos (también los omitidos).
 *
 * @param pgm {import('node-pg-migrate').MigrationBuilder}
 */
export const down = (pgm) => {
    pgm.dropTable('periodos_desactivacion');
};
