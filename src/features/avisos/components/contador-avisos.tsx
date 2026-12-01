'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';

export interface CantidadAvisos {
    cantidad: number | null; // null = no se pudo calcular
    calculadoAt: number;
}

/**
 * Cuántos asuntos requieren atención. "inicial" llega con el layout, que se
 * vuelve a armar después de cada cambio (ver refrescarAvisos). Como no se arma
 * al cambiar de sección, ahí (y al volver a la ventana) se consulta de nuevo,
 * por si el cambio lo hizo otra persona. Siempre gana el cálculo más nuevo.
 */
export function ContadorAvisos({ inicial }: { inicial: CantidadAvisos }) {
    const pathname = usePathname();
    const [consultado, setConsultado] = useState<CantidadAvisos | null>(null);

    useEffect(() => {
        const cancelar = new AbortController();
        async function consultar() {
            try {
                const respuesta = await fetch('/api/avisos/contador', {
                    cache: 'no-store',
                    redirect: 'error', // sin sesión redirige al login
                    signal: cancelar.signal,
                });
                if (respuesta.ok) setConsultado(await respuesta.json());
            } catch {
                // Sin conexión o sin sesión: queda el último valor.
            }
        }
        function alVolver() {
            if (document.visibilityState === 'visible') consultar();
        }
        consultar();
        document.addEventListener('visibilitychange', alVolver);
        return () => {
            cancelar.abort();
            document.removeEventListener('visibilitychange', alVolver);
        };
    }, [pathname]);

    const { cantidad } = consultado && consultado.calculadoAt > inicial.calculadoAt ? consultado : inicial;
    if (cantidad === 0) return null;
    return (
        <span
            className="ml-auto min-w-5 rounded-full bg-primary px-1.5 text-center text-xs leading-5 font-semibold text-primary-foreground group-data-[activo=true]:bg-primary-foreground group-data-[activo=true]:text-primary"
            title={cantidad === null ? 'No se pudieron calcular los avisos' : undefined}
            aria-label={cantidad === null ? 'Avisos sin calcular' : `${cantidad} ${cantidad === 1 ? 'pendiente' : 'pendientes'}`}
        >
            {cantidad ?? '—'}
        </span>
    );
}
