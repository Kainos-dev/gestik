export const up = (pgm) => {
    pgm.addColumn('reposiciones_deuda', {
        origen_fondos: { type: 'origen_fondos', notNull: true, default: 'CUENTA' },
        anulacion_reversible: { type: 'boolean', notNull: true, default: false },
    });
    pgm.addConstraint('reposiciones_deuda', 'reposiciones_caja_solo_ars', {
        check: "origen_fondos <> 'CAJA_AHORRO' OR moneda_pago = 'ARS'",
    });
};

export const down = false;
