export const up = (pgm) => {
    pgm.sql("ALTER TYPE origen_fondos ADD VALUE 'ARQ'");
    pgm.addColumn('gastos_fijos', {
        origen_fondos: { type: 'origen_fondos', notNull: true, default: 'CUENTA' },
    });
    pgm.addColumn('movimientos_cuenta', {
        moneda: { type: 'text', notNull: true, default: 'ARS' },
    });
    pgm.addConstraint('movimientos_cuenta', 'movimientos_cuenta_moneda_check', {
        check: "moneda = 'ARS' OR (moneda = 'USDC' AND cuenta::text = 'ARQ')",
    });
    pgm.sql('ALTER TABLE movimientos_cuenta ALTER COLUMN monto TYPE numeric(18,6)');
    pgm.createTable('transferencias_cuenta', {
        id: { type: 'uuid', primaryKey: true },
        origen: { type: 'origen_fondos', notNull: true },
        destino: { type: 'origen_fondos', notNull: true },
        fecha: { type: 'date', notNull: true },
        monto: { type: 'numeric(14,2)', notNull: true, check: 'monto > 0' },
        descripcion: { type: 'text' },
        created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
    }, { constraints: { check: 'origen <> destino' } });
    pgm.createIndex('transferencias_cuenta', 'origen');
    pgm.createIndex('transferencias_cuenta', 'destino');
};

// Quitar ARQ del enum exige recrearlo y puede dejar gastos archivados sin restauración.
export const down = false;
