import Link from 'next/link';
import { getClientes } from '@/features/clients/queries';
import { ClientesTable } from '@/features/clients/components/clientes-table';
import { getServicios } from '@/features/services/queries';
import { ServiciosTable } from '@/features/services/components/services-table';
import { cn } from '@/lib/utils';

const pestanas = [
    { id: 'servicios', titulo: 'Servicios', href: '/clientes-y-servicios' },
    { id: 'clientes', titulo: 'Clientes', href: '/clientes-y-servicios?tab=clientes' },
] as const;

// La ruta sigue siendo /clientes-y-servicios para no romper enlaces guardados.
export default async function ServiciosYClientesPage({
    searchParams,
}: {
    searchParams: Promise<{ tab?: string }>;
}) {
    const { tab } = await searchParams;
    const mostrarServicios = tab !== 'clientes';
    const actual = mostrarServicios ? 'servicios' : 'clientes';
    const [clientes, servicios] = await Promise.all([
        getClientes(),
        mostrarServicios ? getServicios() : Promise.resolve(null),
    ]);

    return (
        <div className="space-y-4">
            <h1 className="text-2xl font-semibold">Servicios y Clientes</h1>
            <nav aria-label="Servicios y Clientes" className="inline-flex gap-1 rounded-lg bg-muted p-1">
                {pestanas.map(({ id, titulo, href }) => (
                    <Link key={id} href={href} aria-current={id === actual ? 'page' : undefined}
                        className={cn('rounded-md px-3 py-1 text-sm font-medium',
                            id === actual ? 'bg-background shadow-sm' : 'text-muted-foreground hover:text-foreground')}>
                        {titulo}
                    </Link>
                ))}
            </nav>
            {servicios ? (
                <ServiciosTable key="servicios" servicios={servicios} clientes={clientes} />
            ) : (
                <ClientesTable key="clientes" clientes={clientes} />
            )}
        </div>
    );
}
