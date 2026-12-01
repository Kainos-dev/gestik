import { revalidatePath } from 'next/cache';
import { after } from 'next/server';
import { sincronizarAvisosSinFallar } from './sincronizar';

/**
 * Se llama después de guardar cualquier cosa que pueda abrir, cambiar o
 * resolver un aviso. Actualiza el contador del menú (que está en el layout) en
 * la misma respuesta, y el historial después de responder, sin demorarla.
 */
export function refrescarAvisos() {
    revalidatePath('/', 'layout');
    try {
        after(sincronizarAvisosSinFallar);
    } catch {
        // Fuera de un pedido (por ejemplo, en los tests) no hay "después". El
        // historial se pone al día en la próxima sincronización.
    }
}
