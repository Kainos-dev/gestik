/**
 * Eliminación lógica de clientes y conversión de servicios en Ingresos
 * Extraordinarios. Nada se borra físicamente:
 *
 *  - clientes.eliminado_at: el cliente (y sus servicios) dejan de verse y de
 *    contar. Sus cobros se archivan en registros_anulados y sus cargos se
 *    retiran (retirado_at), así que todas las consultas que ya los leen
 *    dejan de contarlos sin tocar cada una.
 *  - clientes_eliminados: bitácora con el resumen mostrado al confirmar y los
 *    ids afectados, para poder restaurar exactamente lo que se quitó.
 *  - servicios.convertido_at: el servicio ya pasó a un ingreso extraordinario.
 *  - conversiones_servicio: copia completa (jsonb) del servicio, sus cargos y
 *    sus cobros antes de convertirlos, y a qué ingreso pasaron.
 */
export const shorthands = undefined;

export const up = (pgm) => {
    pgm.addColumn('clientes', { eliminado_at: { type: 'timestamptz' } });
    pgm.createTable('clientes_eliminados', {
        id: { type: 'text', primaryKey: true, default: pgm.func('gen_random_uuid()') },
        cliente_id: { type: 'text', notNull: true, references: 'clientes' },
        resumen: { type: 'jsonb', notNull: true },
        cargos_retirados: { type: 'jsonb', notNull: true, default: '[]' },
        pagos_archivados: { type: 'jsonb', notNull: true, default: '[]' },
        motivo: { type: 'text' },
        eliminado_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
        restaurado_at: { type: 'timestamptz' },
    });
    pgm.createIndex('clientes_eliminados', 'cliente_id', {
        name: 'clientes_eliminados_vigente_unico',
        unique: true,
        where: 'restaurado_at IS NULL',
    });
    // Los cobros archivados por eliminar un cliente se distinguen de una anulación a mano.
    pgm.addColumn('registros_anulados', { cliente_eliminado_id: { type: 'text' } });

    pgm.addColumn('servicios', { convertido_at: { type: 'timestamptz' } });
    pgm.createTable('conversiones_servicio', {
        id: { type: 'text', primaryKey: true, default: pgm.func('gen_random_uuid()') },
        servicio_id: { type: 'text', notNull: true, references: 'servicios' },
        ingreso_id: { type: 'text', notNull: true, references: 'ingresos_extraordinarios' },
        datos: { type: 'jsonb', notNull: true },
        convertido_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
    });
    pgm.createIndex('conversiones_servicio', 'servicio_id', { unique: true });
};

export const down = (pgm) => {
    pgm.dropTable('conversiones_servicio');
    pgm.dropColumn('servicios', 'convertido_at');
    pgm.dropColumn('registros_anulados', 'cliente_eliminado_id');
    pgm.dropTable('clientes_eliminados');
    pgm.dropColumn('clientes', 'eliminado_at');
};
