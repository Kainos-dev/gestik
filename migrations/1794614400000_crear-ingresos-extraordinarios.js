/**
 * Ingresos Extraordinarios: dinero que otras personas nos deben sin ser
 * clientes ni tener un servicio (venta de equipamiento, devoluciones,
 * préstamos otorgados…).
 *
 *  - ingresos_extraordinarios: la deuda (persona en texto libre, concepto,
 *    categoría, importe total, moneda, modalidad). Nunca acredita nada solo.
 *  - ingresos_extraordinarios_cuotas: el calendario. Pago único = una fila;
 *    cuotas = N filas (el último centavo sobrante va a las primeras); sin
 *    vencimiento = ninguna fila.
 *  - ingresos_extraordinarios_cobros: el dinero que realmente se recibió, con
 *    su cuenta de destino. Como los pagos de servicios, no se asocia a una
 *    cuota puntual: se aplica de la más vieja a la más nueva ("cascada"), así
 *    un cobro parcial o anticipado se reparte solo.
 *
 * Un cobro anulado sale de su tabla y queda en registros_anulados (mismo
 * mecanismo que pagos), por eso no hay filtros de "anulado" en las consultas.
 */
export const shorthands = undefined;

export const up = (pgm) => {
    pgm.createTable('ingresos_extraordinarios', {
        id: { type: 'text', primaryKey: true, default: pgm.func('gen_random_uuid()') },
        persona: { type: 'text', notNull: true, check: "btrim(persona) <> ''" },
        concepto: { type: 'text', notNull: true, check: "btrim(concepto) <> ''" },
        categoria: {
            type: 'text',
            notNull: true,
            check: "categoria IN ('VENTA_EQUIPAMIENTO','DEVOLUCION_DINERO','PRESTAMO_OTORGADO','OTROS')",
        },
        monto_total: { type: 'numeric(14,2)', notNull: true, check: 'monto_total > 0' },
        moneda: { type: 'moneda', notNull: true },
        modalidad: { type: 'text', notNull: true, check: "modalidad IN ('SIN_VENCIMIENTO','PAGO_UNICO','CUOTAS')" },
        notas: { type: 'text' },
        // De dónde viene si nació de convertir un servicio (sólo trazabilidad).
        servicio_origen_id: { type: 'text' },
        created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
        updated_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
        // Anulación lógica reversible: la fila no se borra.
        anulado_at: { type: 'timestamptz' },
        anulado_motivo: { type: 'text' },
    });

    pgm.createTable('ingresos_extraordinarios_cuotas', {
        id: { type: 'text', primaryKey: true, default: pgm.func('gen_random_uuid()') },
        ingreso_id: { type: 'text', notNull: true, references: 'ingresos_extraordinarios', onDelete: 'CASCADE' },
        numero: { type: 'integer', notNull: true, check: 'numero > 0' },
        fecha: { type: 'date', notNull: true },
        monto: { type: 'numeric(14,2)', notNull: true, check: 'monto > 0' },
    });
    pgm.createIndex('ingresos_extraordinarios_cuotas', ['ingreso_id', 'numero'], { unique: true });
    pgm.createIndex('ingresos_extraordinarios_cuotas', 'fecha');

    pgm.createTable('ingresos_extraordinarios_cobros', {
        id: { type: 'text', primaryKey: true, default: pgm.func('gen_random_uuid()') },
        ingreso_id: { type: 'text', notNull: true, references: 'ingresos_extraordinarios' },
        fecha: { type: 'date', notNull: true },
        monto: { type: 'numeric(14,2)', notNull: true, check: 'monto > 0' },
        moneda: { type: 'moneda', notNull: true },
        // USD cobrado en Mercado Pago se valúa con el blue del día (como pagos);
        // se guarda la cotización sólo cuando vino de una conversión de servicio.
        tipo_cambio: { type: 'numeric' },
        cuenta_destino: { type: 'origen_fondos', notNull: true, default: 'CUENTA' },
        notas: { type: 'text' },
        // Si el cobro nació de un pago de servicio convertido.
        pago_origen_id: { type: 'text' },
        created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
        updated_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
    });
    pgm.createIndex('ingresos_extraordinarios_cobros', 'ingreso_id');
    pgm.createIndex('ingresos_extraordinarios_cobros', 'cuenta_destino');
    // Un USD sólo puede entrar a Mercado Pago o ARQ (USDC): Efectivo y Caja de Ahorro son en pesos.
    pgm.addConstraint('ingresos_extraordinarios_cobros', 'ie_cobros_moneda_cuenta', {
        check: "moneda = 'ARS' OR cuenta_destino IN ('CUENTA'::origen_fondos, 'ARQ'::origen_fondos)",
    });

    // registros_anulados admite ahora también los cobros extraordinarios.
    pgm.sql(`ALTER TABLE registros_anulados DROP CONSTRAINT IF EXISTS registros_anulados_tabla_check`);
    pgm.sql(`ALTER TABLE registros_anulados ADD CONSTRAINT registros_anulados_tabla_check
             CHECK (tabla IN ('pagos', 'gastos', 'ingresos_extraordinarios_cobros'))`);
};

export const down = (pgm) => {
    // OJO: los cobros extraordinarios anulados se pierden con las tablas.
    pgm.sql(`DELETE FROM registros_anulados WHERE tabla = 'ingresos_extraordinarios_cobros'`);
    pgm.sql(`ALTER TABLE registros_anulados DROP CONSTRAINT IF EXISTS registros_anulados_tabla_check`);
    pgm.sql(`ALTER TABLE registros_anulados ADD CONSTRAINT registros_anulados_tabla_check CHECK (tabla IN ('pagos', 'gastos'))`);
    pgm.dropTable('ingresos_extraordinarios_cobros');
    pgm.dropTable('ingresos_extraordinarios_cuotas');
    pgm.dropTable('ingresos_extraordinarios');
};
