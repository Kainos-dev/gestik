const tabla = 'registros_anulados';
const restriccion = 'registros_anulados_tabla_check';

export const up = (pgm) => {
    pgm.dropConstraint(tabla, restriccion);
    pgm.addConstraint(tabla, restriccion, { check: "tabla IN ('pagos', 'gastos')" });
};

// PostgreSQL impide volver atrás si existen registros archivados de gastos.
export const down = (pgm) => {
    pgm.dropConstraint(tabla, restriccion);
    pgm.addConstraint(tabla, restriccion, { check: "tabla IN ('pagos')" });
};
