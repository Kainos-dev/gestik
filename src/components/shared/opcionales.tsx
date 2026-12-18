import type { ReactNode } from 'react';

/** En el Panel Móvil lo que casi nunca se completa queda plegado; en el resto se ve igual que siempre. */
export function Opcionales({ plegados, children }: { plegados?: boolean; children: ReactNode }) {
    if (!plegados) return <>{children}</>;
    return (
        <details>
            <summary className="cursor-pointer py-2 text-sm font-medium text-muted-foreground">Más datos (opcional)</summary>
            <div className="space-y-4 pt-2">{children}</div>
        </details>
    );
}
