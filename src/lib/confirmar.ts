/** En el Panel Móvil cada operación se confirma antes de guardar; en el resto no cambia nada. */
export const confirmarSi = (activo: boolean | undefined, mensaje: string) => !activo || window.confirm(mensaje);
