import { getCantidadAvisos } from '../cantidad';
import { ContadorAvisos } from './contador-avisos';

/** Va dentro de un <Suspense>: el menú y la página no lo esperan. */
export async function ContadorInicial() {
    return <ContadorAvisos inicial={await getCantidadAvisos()} />;
}
