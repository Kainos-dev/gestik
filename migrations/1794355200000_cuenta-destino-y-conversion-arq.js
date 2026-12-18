/* eslint-disable camelcase */

// - pagos.cuenta_destino: a qué cuenta entró cada ingreso. Los anteriores
//   quedan en Mercado Pago, que es donde se venían sumando.
// - movimientos_cuenta y reposiciones_deuda: la misma conversión de ARQ que ya
//   tienen los gastos (USDC primero, pesos por lo que falte).
// - servicios.cobra_al_finalizar: el período se cobra cuando termina. Ningún
//   servicio nuevo puede activarlo desde la aplicación.
exports.up = (pgm) => {
    pgm.sql(`
        ALTER TABLE pagos ADD COLUMN cuenta_destino origen_fondos NOT NULL DEFAULT 'CUENTA';
        ALTER TABLE pagos ADD CONSTRAINT pagos_efectivo_en_pesos
            CHECK (cuenta_destino <> 'CAJA_AHORRO' OR moneda_pago = 'ARS');

        ALTER TABLE movimientos_cuenta
            ADD COLUMN arq_usdc numeric(18,6),
            ADD COLUMN arq_ars numeric(14,2),
            ADD COLUMN arq_cotizacion numeric(14,4),
            ADD COLUMN arq_cotizacion_at timestamptz;
        ALTER TABLE movimientos_cuenta ADD CONSTRAINT movimientos_conversion_arq CHECK (
            num_nonnulls(arq_usdc, arq_ars, arq_cotizacion, arq_cotizacion_at) = 0
            OR (num_nonnulls(arq_usdc, arq_ars, arq_cotizacion, arq_cotizacion_at) = 4
                AND tipo = 'RETIRO' AND cuenta = 'ARQ' AND moneda = 'USDC'
                AND arq_usdc >= 0 AND arq_usdc < monto AND arq_cotizacion > 0 AND arq_ars > 0
                AND arq_ars = round((monto - arq_usdc) * arq_cotizacion, 2)));

        ALTER TABLE reposiciones_deuda
            ADD COLUMN arq_usdc numeric(18,6),
            ADD COLUMN arq_ars numeric(14,2),
            ADD COLUMN arq_cotizacion numeric(14,4),
            ADD COLUMN arq_cotizacion_at timestamptz;
        ALTER TABLE reposiciones_deuda ADD CONSTRAINT reposiciones_conversion_arq CHECK (
            num_nonnulls(arq_usdc, arq_ars, arq_cotizacion, arq_cotizacion_at) = 0
            OR (num_nonnulls(arq_usdc, arq_ars, arq_cotizacion, arq_cotizacion_at) = 4
                AND origen_fondos = 'ARQ' AND moneda_pago = 'USD'
                AND arq_usdc >= 0 AND arq_usdc < monto_pagado AND arq_cotizacion > 0 AND arq_ars > 0
                AND arq_ars = round((monto_pagado - arq_usdc) * arq_cotizacion, 2)));

        ALTER TABLE servicios ADD COLUMN cobra_al_finalizar boolean NOT NULL DEFAULT false;
    `);
};

// Sólo se puede bajar si no se usó nada: quitar las columnas cambiaría saldos.
exports.down = (pgm) => {
    pgm.sql(`
        DO $$ BEGIN
            IF EXISTS (SELECT 1 FROM pagos WHERE cuenta_destino <> 'CUENTA')
               OR EXISTS (SELECT 1 FROM movimientos_cuenta WHERE arq_ars IS NOT NULL)
               OR EXISTS (SELECT 1 FROM reposiciones_deuda WHERE arq_ars IS NOT NULL)
               OR EXISTS (SELECT 1 FROM servicios WHERE cobra_al_finalizar)
            THEN RAISE EXCEPTION 'Hay datos que dependen de esta migración: no se puede revertir';
            END IF;
        END $$;
        ALTER TABLE servicios DROP COLUMN cobra_al_finalizar;
        ALTER TABLE reposiciones_deuda DROP CONSTRAINT reposiciones_conversion_arq,
            DROP COLUMN arq_usdc, DROP COLUMN arq_ars, DROP COLUMN arq_cotizacion, DROP COLUMN arq_cotizacion_at;
        ALTER TABLE movimientos_cuenta DROP CONSTRAINT movimientos_conversion_arq,
            DROP COLUMN arq_usdc, DROP COLUMN arq_ars, DROP COLUMN arq_cotizacion, DROP COLUMN arq_cotizacion_at;
        ALTER TABLE pagos DROP CONSTRAINT pagos_efectivo_en_pesos, DROP COLUMN cuenta_destino;
    `);
};
