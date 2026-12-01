import type { CantidadAvisos } from './components/contador-avisos';
import { getAvisos } from './queries';

/** Para el menú. Si falla, no tira toda la app: devuelve null, nunca un 0 falso. */
export async function getCantidadAvisos(): Promise<CantidadAvisos> {
    const ahora = Date.now();
    try {
        const { pendientes, calculadoAt } = await getAvisos();
        return { cantidad: pendientes.length, calculadoAt };
    } catch (error) {
        console.error('No se pudieron calcular los avisos:', error);
        return { cantidad: null, calculadoAt: ahora };
    }
}
