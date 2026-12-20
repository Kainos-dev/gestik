/**
 * Un servicio en USD puede haberse cobrado en pesos (o al revés). Los pagos de
 * servicio guardan las dos cosas: lo acreditado a la deuda (monto/moneda) y lo
 * que realmente llegó a la cuenta (monto_pagado/moneda_pago). Al convertir un
 * servicio en ingreso extraordinario hay que conservar las dos, o el saldo de
 * la cuenta cambiaría. Estas columnas quedan vacías en un cobro común (lo
 * recibido es lo mismo que lo acreditado).
 */
export const shorthands = undefined;

export const up = (pgm) => {
    pgm.addColumns('ingresos_extraordinarios_cobros', {
        monto_recibido: { type: 'numeric(14,2)', check: 'monto_recibido > 0' },
        moneda_recibida: { type: 'moneda' },
    });
    pgm.addConstraint('ingresos_extraordinarios_cobros', 'ie_cobros_recibido_completo', {
        check: '(monto_recibido IS NULL) = (moneda_recibida IS NULL)',
    });
    // La restricción de cuentas mira lo que realmente entró a la cuenta.
    pgm.dropConstraint('ingresos_extraordinarios_cobros', 'ie_cobros_moneda_cuenta');
    pgm.addConstraint('ingresos_extraordinarios_cobros', 'ie_cobros_moneda_cuenta', {
        check: "COALESCE(moneda_recibida, moneda) = 'ARS' OR cuenta_destino IN ('CUENTA'::origen_fondos, 'ARQ'::origen_fondos)",
    });
};

export const down = (pgm) => {
    pgm.dropConstraint('ingresos_extraordinarios_cobros', 'ie_cobros_moneda_cuenta');
    pgm.addConstraint('ingresos_extraordinarios_cobros', 'ie_cobros_moneda_cuenta', {
        check: "moneda = 'ARS' OR cuenta_destino IN ('CUENTA'::origen_fondos, 'ARQ'::origen_fondos)",
    });
    pgm.dropConstraint('ingresos_extraordinarios_cobros', 'ie_cobros_recibido_completo');
    pgm.dropColumns('ingresos_extraordinarios_cobros', ['monto_recibido', 'moneda_recibida']);
};
