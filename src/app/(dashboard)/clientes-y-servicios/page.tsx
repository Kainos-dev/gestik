import Link from 'next/link';
import { getClientes } from '@/features/clients/queries';
import { ClientesTable } from '@/features/clients/components/clientes-table';
import { NuevoClienteDialog } from '@/features/clients/components/new-client-dialog';
import { getServicios } from '@/features/services/queries';
import { ServiciosTable } from '@/features/services/components/services-table';
import { NuevoServicioDialog } from '@/features/services/components/new-service-dialog';
import { cn } from '@/lib/utils';

const pestanas = [
    { id: 'clientes', titulo: 'Clientes', href: '/clientes-y-servicios' },
    { id: 'servicios', titulo: 'Servicios', href: '/clientes-y-servicios?tab=servicios' },
] as const;

export default async function ClientesYServiciosPage({
    searchParams,
}: {
    searchParams: Promise<{ tab?: string }>;
}) {
    const { tab } = await searchParams;
    const mostrarServicios = tab === 'servicios';
    const actual = mostrarServicios ? 'servicios' : 'clientes';
    const [clientes, servicios] = await Promise.all([
        getClientes(),
        mostrarServicios ? getServicios() : Promise.resolve(null),
    ]);

    return (
        <div className="space-y-4">
            <h1 className="text-2xl font-semibold">Clientes y Servicios</h1>
            <nav aria-label="Clientes y Servicios" className="inline-flex gap-1 rounded-lg bg-muted p-1">
                {pestanas.map(({ id, titulo, href }) => (
                    <Link key={id} href={href} aria-current={id === actual ? 'page' : undefined}
                        className={cn('rounded-md px-3 py-1 text-sm font-medium',
                            id === actual ? 'bg-background shadow-sm' : 'text-muted-foreground hover:text-foreground')}>
                        {titulo}
                    </Link>
                ))}
            </nav>
            {servicios ? (
                <>
                    <div className="flex justify-end"><NuevoServicioDialog clientes={clientes} /></div>
                    <ServiciosTable key="servicios" servicios={servicios} clientes={clientes} />
                </>
            ) : (
                <>
                    <div className="flex justify-end"><NuevoClienteDialog /></div>
                    <ClientesTable key="clientes" clientes={clientes} />
                </>
            )}
        </div>
    );
}
