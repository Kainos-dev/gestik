/**
 * Historial de Avisos y eventos para una futura mensajería.
 *
 * Los avisos vigentes NO se leen de acá: se calculan siempre a partir de los
 * cargos, los vencimientos y los saldos (src/features/avisos). Estas tablas
 * sólo guardan cuándo se abrió y se cerró cada uno, y qué cambió.
 *
 * - avisos: un episodio por fila. Como mucho uno abierto por clave.
 * - avisos_eventos: sólo se agregan filas. "id" es creciente, para que un
 *   consumidor sepa desde cuál seguir.
 *
 * @type {import('node-pg-migrate').ColumnDefinitions | undefined}
 */
export const shorthands = undefined;

/** @param pgm {import('node-pg-migrate').MigrationBuilder} */
export const up = (pgm) => {
    pgm.createTable('avisos', {
        id: { type: 'uuid', primaryKey: true, default: pgm.func('gen_random_uuid()') },
        clave: { type: 'text', notNull: true },
        tipo: { type: 'text', notNull: true, check: "tipo IN ('COBRO', 'PAGO', 'SALDO')" },
        nivel: { type: 'text', notNull: true, check: "nivel IN ('ATENCION', 'URGENTE')" },
        titulo: { type: 'text', notNull: true },
        detalle: { type: 'text', notNull: true },
        abierto_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
        actualizado_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
        resuelto_at: { type: 'timestamptz' },
    });
    pgm.createIndex('avisos', 'clave', { name: 'avisos_abierto_unico', unique: true, where: 'resuelto_at IS NULL' });
    pgm.createIndex('avisos', 'resuelto_at');

    pgm.createTable('avisos_eventos', {
        id: { type: 'bigint', primaryKey: true, sequenceGenerated: { precedence: 'ALWAYS' } },
        aviso_id: { type: 'uuid', notNull: true, references: 'avisos', onDelete: 'RESTRICT' },
        tipo: { type: 'text', notNull: true, check: "tipo IN ('ABIERTO', 'ACTUALIZADO', 'RESUELTO')" },
        nivel: { type: 'text', notNull: true },
        detalle: { type: 'text', notNull: true },
        created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
    });
    pgm.createIndex('avisos_eventos', 'aviso_id');
};

/** @param pgm {import('node-pg-migrate').MigrationBuilder} */
export const down = (pgm) => {
    pgm.dropTable('avisos_eventos');
    pgm.dropTable('avisos');
};
