// Último día en que se presta el servicio (inclusive). NULL = sin finalización
// programada. Es un date, sin hora ni zona horaria: no puede correrse de día.
//
// cobrar_desde: día en que se reactivó por última vez. No se genera ni se
// proyecta ningún cobro anterior, así los meses en pausa no se cobran.
// NULL = nunca se reactivó.
//
// No toca ninguna fila existente ni el estado de ningún servicio.
export const up = (pgm) => {
    pgm.addColumns('servicios', { fecha_fin: { type: 'date' }, cobrar_desde: { type: 'date' } });
};

// OJO: bajar esta migración pierde las fechas de finalización y de reactivación.
export const down = (pgm) => {
    pgm.dropColumns('servicios', ['fecha_fin', 'cobrar_desde']);
};
