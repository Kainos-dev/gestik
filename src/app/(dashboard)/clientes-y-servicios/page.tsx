import { getClientes, getClientesEliminados } from '@/features/clients/queries';
import { ClientesTable } from '@/features/clients/components/clientes-table';
import { getServiciosDelRequest } from '@/features/services/queries';
import { ServiciosTable } from '@/features/services/components/services-table';
import { PestanasServiciosYClientes } from './pestanas';

// La ruta sigue siendo /clientes-y-servicios para no romper enlaces guardados.
// Trae las dos listas juntas (en paralelo) para que cambiar de pestaña no
// necesite volver al servidor.
export default async function ServiciosYClientesPage() {
    const [clientes, servicios, eliminados] = await Promise.all([getClientes(), getServiciosDelRequest(), getClientesEliminados()]);

    return (
        <div className="space-y-4">
            <h1 className="text-2xl font-semibold">Servicios y Clientes</h1>
            <PestanasServiciosYClientes
                servicios={<ServiciosTable servicios={servicios} clientes={clientes} />}
                clientes={<ClientesTable clientes={clientes} eliminados={eliminados} />}
            />
        </div>
    );
}
