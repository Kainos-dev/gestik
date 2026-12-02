export const up = (pgm) => {
    pgm.addColumn('cargos', { retirado_at: { type: 'timestamptz' } });
    pgm.dropConstraint('cargos', 'cargos_servicio_periodo_unique');
    pgm.sql(`CREATE UNIQUE INDEX cargos_servicio_periodo_activo_unique
             ON cargos (servicio_id, periodo) WHERE retirado_at IS NULL`);
};

export const down = (pgm) => {
    pgm.sql(`
        DO $gestik$ BEGIN
            IF EXISTS (SELECT 1 FROM cargos WHERE retirado_at IS NOT NULL) THEN
                RAISE EXCEPTION 'Hay cargos retirados. Se requiere una reversión que preserve su historial.';
            END IF;
        END $gestik$;
        ALTER TABLE cargos ADD CONSTRAINT cargos_servicio_periodo_unique UNIQUE (servicio_id, periodo);
        DROP INDEX cargos_servicio_periodo_activo_unique;
        ALTER TABLE cargos DROP COLUMN retirado_at;
    `);
};

