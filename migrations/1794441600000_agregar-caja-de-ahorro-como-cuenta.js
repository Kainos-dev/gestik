/**
 * Caja de Ahorro vuelve como cuarta cuenta, INDEPENDIENTE de Efectivo.
 *
 * Ojo con los identificadores internos: cuando la vieja "Caja de ahorro" se
 * renombró a "Efectivo" sólo cambió la etiqueta; en la base su valor sigue
 * siendo 'CAJA_AHORRO' y arrastra todo su historial. Por eso la cuenta nueva
 * usa un valor propio, 'AHORRO', y 'CAJA_AHORRO' NO se toca ni se renombra.
 *
 * El valor nuevo del enum no se puede usar en la misma transacción que lo
 * crea: el saldo inicial se carga en la migración siguiente.
 */
export const shorthands = undefined;

export const up = (pgm) => {
    // Fuera de la transacción: el valor nuevo tiene que estar confirmado antes de usarlo en la migración siguiente.
    pgm.noTransaction();
    pgm.sql("ALTER TYPE origen_fondos ADD VALUE IF NOT EXISTS 'AHORRO'");
};

// Quitar un valor de un enum exige recrearlo y dejaría movimientos sin cuenta.
export const down = false;
