// src/app/(dashboard)/avisos/page.tsx
import { AvisosPanel } from '@/features/avisos/components/avisos-panel';
import { getAvisos, getAvisosResueltos } from '@/features/avisos/queries';
import { getClientes } from '@/features/clients/queries';

export default async function AvisosPage() {
    const [{ pendientes, proximos }, resueltos, clientes] = await Promise.all([getAvisos(), getAvisosResueltos(), getClientes()]);
    const cantidad = pendientes.length;

    return (
        <div className="space-y-4">
            <div>
                <h1 className="text-2xl font-semibold">Avisos</h1>
                <p className="text-xs text-muted-foreground">
                    {cantidad === 0
                        ? 'Nada requiere atención.'
                        : `${cantidad} ${cantidad === 1 ? 'asunto requiere' : 'asuntos requieren'} atención.`}{' '}
                    Se actualizan solos cuando se resuelven, desde acá o desde otra sección.
                </p>
            </div>
            <AvisosPanel pendientes={pendientes} proximos={proximos} resueltos={resueltos} clientes={clientes} />
        </div>
    );
}
