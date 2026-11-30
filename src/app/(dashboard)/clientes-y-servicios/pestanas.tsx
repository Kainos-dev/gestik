'use client';

import type { MouseEvent, ReactNode } from 'react';
import { useSearchParams } from 'next/navigation';
import { cn } from '@/lib/utils';

const pestanas = [
    { id: 'servicios', titulo: 'Servicios', href: '/clientes-y-servicios' },
    { id: 'clientes', titulo: 'Clientes', href: '/clientes-y-servicios?tab=clientes' },
] as const;

// La pestaña vive en la URL (?tab=clientes), pero se cambia con pushState: Next
// actualiza useSearchParams sin pedirle nada al servidor, y Atrás/Adelante y los
// enlaces guardados siguen andando.
export function PestanasServiciosYClientes({ servicios, clientes }: { servicios: ReactNode; clientes: ReactNode }) {
    const actual = useSearchParams().get('tab') === 'clientes' ? 'clientes' : 'servicios';

    function cambiar(evento: MouseEvent, href: string) {
        // Ctrl/Cmd/Shift + clic sigue abriendo otra pestaña del navegador.
        if (evento.ctrlKey || evento.metaKey || evento.shiftKey || evento.altKey) return;
        evento.preventDefault();
        window.history.pushState(null, '', href);
    }

    return (
        <>
            <nav aria-label="Servicios y Clientes" className="inline-flex gap-1 rounded-lg bg-muted p-1">
                {pestanas.map(({ id, titulo, href }) => (
                    <a
                        key={id}
                        href={href}
                        onClick={(evento) => cambiar(evento, href)}
                        aria-current={id === actual ? 'page' : undefined}
                        className={cn(
                            'rounded-md px-3 py-1 text-sm font-medium',
                            id === actual ? 'bg-background shadow-sm' : 'text-muted-foreground hover:text-foreground'
                        )}
                    >
                        {titulo}
                    </a>
                ))}
            </nav>
            {actual === 'servicios' ? servicios : clientes}
        </>
    );
}
