import { after } from 'next/server';
import type { CantidadAvisos } from './components/contador-avisos';
import { getAvisos } from './queries';
import { sincronizarSiCambio } from './sincronizar';

/** Para el menú. Si falla, no tira toda la app: devuelve null, nunca un 0 falso. */
export async function getCantidadAvisos(): Promise<CantidadAvisos> {
    const ahora = Date.now();
    try {
        const avisos = await getAvisos();
        after(() => sincronizarSiCambio(avisos)); // después de responder, sin demorar
        return { cantidad: avisos.pendientes.length, calculadoAt: avisos.calculadoAt };
    } catch (error) {
        console.error('No se pudieron calcular los avisos:', error);
        return { cantidad: null, calculadoAt: ahora };
    }
}
