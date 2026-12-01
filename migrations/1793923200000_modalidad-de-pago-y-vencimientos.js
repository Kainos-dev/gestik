/**
 * Modalidad de pago de los gastos fijos y vencimientos de los manuales.
 *
 * - gastos_fijos.modalidad_pago: AUTOMATICO para todos los que ya existen, así
 *   que nada cambia hasta que se edite un gasto fijo.
 * - vencimientos_gasto_fijo: lo que hay que pagar de un gasto manual (el
 *   equivalente de "cargos"). Uno solo por gasto fijo y fecha. Si está pagado
 *   no se guarda: lo está cuando un gasto vigente lo tiene en vencimiento_id.
 * - gastos.vencimiento_id: único, así un vencimiento nunca se descuenta dos
 *   veces. Viaja en la copia al anular (registros_anulados), por eso anular lo
 *   devuelve a pendiente y restaurar lo vuelve a pagar.
 *
 * No modifica ninguna fila existente.
 *
 * @type {import('node-pg-migrate').ColumnDefinitions | undefined}
 */
export const shorthands = undefined;

/** @param pgm {import('node-pg-migrate').MigrationBuilder} */
export const up = (pgm) => {
    pgm.createType('modalidad_pago_gasto', ['AUTOMATICO', 'MANUAL']);
    pgm.addColumn('gastos_fijos', {
        modalidad_pago: { type: 'modalidad_pago_gasto', notNull: true, default: 'AUTOMATICO' },
    });

    pgm.createTable('vencimientos_gasto_fijo', {
        id: { type: 'text', primaryKey: true, default: pgm.func('gen_random_uuid()::text') },
        // NULL = el gasto fijo se eliminó (sólo se puede sin pendientes): queda como historial.
        gasto_fijo_id: { type: 'text', references: 'gastos_fijos', onDelete: 'SET NULL' },
        nombre: { type: 'text', notNull: true },
        vencimiento: { type: 'date', notNull: true },
        monto: { type: 'numeric(12,2)', notNull: true, check: 'monto > 0' },
        moneda: { type: 'moneda', notNull: true },
        numero_cuota: { type: 'integer', check: 'numero_cuota > 0' },
        descartado_at: { type: 'timestamptz' },
        motivo_descarte: { type: 'text' },
        created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
    });
    pgm.addConstraint('vencimientos_gasto_fijo', 'vencimientos_gasto_fijo_unico', {
        unique: ['gasto_fijo_id', 'vencimiento'],
    });
    pgm.addConstraint('vencimientos_gasto_fijo', 'vencimientos_gasto_fijo_descarte', {
        check: `(descartado_at IS NULL AND motivo_descarte IS NULL)
             OR (descartado_at IS NOT NULL AND motivo_descarte IS NOT NULL AND btrim(motivo_descarte) <> '')`,
    });

    pgm.addColumn('gastos', {
        vencimiento_id: { type: 'text', references: 'vencimientos_gasto_fijo', onDelete: 'RESTRICT' },
    });
    pgm.createIndex('gastos', 'vencimiento_id', {
        name: 'gastos_vencimiento_unico',
        unique: true,
        where: 'vencimiento_id IS NOT NULL',
    });
};

/**
 * Sólo se puede bajar si nunca se usó: con un gasto manual, el código anterior
 * lo descontaría solo, y con vencimientos se perdería qué está pendiente.
 *
 * @param pgm {import('node-pg-migrate').MigrationBuilder}
 */
export const down = (pgm) => {
    pgm.sql(`DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM vencimientos_gasto_fijo)
           OR EXISTS (SELECT 1 FROM gastos_fijos WHERE modalidad_pago = 'MANUAL') THEN
            RAISE EXCEPTION 'Hay gastos manuales o vencimientos: no se puede volver atrás sin perderlos';
        END IF;
    END $$`);
    pgm.dropIndex('gastos', 'vencimiento_id', { name: 'gastos_vencimiento_unico' });
    pgm.dropColumn('gastos', 'vencimiento_id');
    pgm.dropTable('vencimientos_gasto_fijo');
    pgm.dropColumn('gastos_fijos', 'modalidad_pago');
    pgm.dropType('modalidad_pago_gasto');
};
