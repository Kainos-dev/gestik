/**
 * ¿El pedido viene de un celular? Decide quién ve el Panel Móvil. Las tablets y
 * las computadoras (aunque la ventana sea angosta) no cuentan.
 */
export function esCelular(cabeceras: { get(nombre: string): string | null }): boolean {
    const pista = cabeceras.get('sec-ch-ua-mobile');
    if (pista) return pista === '?1';
    return /iPhone|iPod|Android.+Mobile|Windows Phone/i.test(cabeceras.get('user-agent') ?? '');
}
