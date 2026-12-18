/** Para que un doble toque no envíe dos veces mientras la primera todavía no respondió. */
export function crearCandado() {
    let ocupado = false;
    return {
        ocupado: () => ocupado,
        tomar() {
            if (ocupado) return false;
            ocupado = true;
            return true;
        },
        soltar() {
            ocupado = false;
        },
    };
}
