export const up = (pgm) => {
    pgm.sql(`
        CREATE TABLE ajustes_saldo (
            id uuid PRIMARY KEY,
            cuenta origen_fondos NOT NULL CHECK (cuenta IN ('CUENTA', 'CAJA_AHORRO', 'ARQ')),
            moneda text NOT NULL CHECK (moneda = 'ARS' OR (cuenta = 'ARQ' AND moneda = 'USDC')),
            fecha date NOT NULL,
            saldo_anterior numeric NOT NULL,
            saldo_objetivo numeric NOT NULL,
            diferencia numeric GENERATED ALWAYS AS (saldo_objetivo - saldo_anterior) STORED,
            motivo text NOT NULL CHECK (char_length(btrim(motivo)) BETWEEN 3 AND 500),
            created_at timestamptz NOT NULL DEFAULT now(),
            CHECK (saldo_anterior <> saldo_objetivo)
        );
        CREATE INDEX ajustes_saldo_cuenta_fecha_idx ON ajustes_saldo (cuenta, fecha);
    `);
};

export const down = (pgm) => {
    pgm.sql(`
        DO $gestik$ BEGIN
            IF EXISTS (SELECT 1 FROM ajustes_saldo) THEN
                RAISE EXCEPTION 'Hay ajustes asentados. Se requiere una reversión que preserve su historial.';
            END IF;
        END $gestik$;
        DROP TABLE ajustes_saldo;
    `);
};
