'use client';

import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

/**
 * Renglón de arriba de un listado: buscador, filtros pegados a su derecha y
 * acciones al final. Si no entra todo, baja de renglón; en mobile se apila.
 * Todos los listados usan este componente (casi siempre a través de DataTable)
 * para que el buscador mida lo mismo en toda la app.
 */
export function BarraHerramientas({
    buscador,
    filtros,
    acciones,
}: {
    buscador?: { placeholder: string; value: string; onChange: (value: string) => void };
    filtros?: ReactNode;
    acciones?: ReactNode;
}) {
    return (
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
            {buscador && (
                <Input
                    placeholder={buscador.placeholder}
                    value={buscador.value}
                    onChange={(e) => buscador.onChange(e.target.value)}
                    aria-label={buscador.placeholder}
                    className="sm:w-96"
                />
            )}
            {filtros}
            {acciones && <div className="flex flex-wrap justify-end gap-2 sm:ml-auto">{acciones}</div>}
        </div>
    );
}

/** Botonera para elegir qué registros se ven, con la cantidad de cada opción. */
export function BotoneraVistas<T extends string>({
    etiqueta,
    vistas,
    actual,
    onChange,
}: {
    etiqueta: string; // para lectores de pantalla
    vistas: { value: T; label: string; cantidad: number }[];
    actual: T;
    onChange: (vista: T) => void;
}) {
    return (
        <div role="group" aria-label={etiqueta} className="inline-flex w-full rounded-md border p-0.5 sm:w-auto">
            {vistas.map((v) => (
                <Button
                    key={v.value}
                    type="button"
                    size="sm"
                    variant={actual === v.value ? 'default' : 'ghost'}
                    aria-pressed={actual === v.value}
                    className="flex-1 sm:flex-none"
                    onClick={() => onChange(v.value)}
                >
                    {v.label}
                    <span className="text-xs opacity-70">{v.cantidad}</span>
                </Button>
            ))}
        </div>
    );
}
