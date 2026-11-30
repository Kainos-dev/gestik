// src/components/shared/date-picker.tsx
'use client';

import { useState } from 'react';
import { es } from 'date-fns/locale';
import { CalendarIcon } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn, dateToSqlDateString, formatDate } from '@/lib/utils';

interface DatePickerProps {
    id?: string;
    value?: Date;
    onChange: (date: Date) => void;
    className?: string;
    // Texto del botón cuando no hay fecha
    placeholder?: string;
    // Días a señalar con un punto ("YYYY-MM-DD") y qué significan
    marcados?: string[];
    leyendaMarcados?: string;
    // Primer día que se puede elegir
    desde?: Date;
    // Mes que se abre si todavía no hay fecha elegida
    mesInicial?: Date;
    // Si viene, se puede dejar la fecha vacía
    onClear?: () => void;
}

// Igual criterio que formatDate/calcularEstadoCargo/calcularEstadoRenovacion:
// una fecha "elegida" en un form se guarda como medianoche UTC del día
// seleccionado, sin importar la timezone de quien la eligió. Esto reproduce
// exactamente lo que el <input type="date"> nativo ya producía (z.coerce.date()
// sobre un string "YYYY-MM-DD" siempre da medianoche UTC).
function toUtcMidnight(date: Date): Date {
    return new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
}

// El Calendar (react-day-picker) trabaja con fechas "locales" para posicionar
// la grilla — convierte el valor UTC-medianoche guardado a un Date local con
// los mismos año/mes/día, leyendo los getters UTC (mismo criterio que el resto
// del código para no correrse un día en timezones negativas).
function toLocalForCalendar(date?: Date): Date | undefined {
    if (!date) return undefined;
    return new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

export function DatePicker({
    id,
    value,
    onChange,
    className,
    placeholder = 'Seleccionar fecha',
    marcados,
    leyendaMarcados,
    desde,
    mesInicial,
    onClear,
}: DatePickerProps) {
    const [open, setOpen] = useState(false);
    const diasMarcados = new Set(marcados);
    const primerDia = toLocalForCalendar(desde);

    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger
                render={
                    <Button
                        id={id}
                        type="button"
                        variant="outline"
                        className={cn('w-full justify-start font-normal', !value && 'text-muted-foreground', className)}
                    >
                        <CalendarIcon className="size-4" />
                        {value ? formatDate(value) : placeholder}
                    </Button>
                }
            />
            <PopoverContent className="w-auto p-0">
                <Calendar
                    mode="single"
                    locale={es}
                    selected={toLocalForCalendar(value)}
                    defaultMonth={toLocalForCalendar(value ?? mesInicial)}
                    disabled={primerDia && { before: primerDia }}
                    modifiers={{ marcado: (dia) => diasMarcados.has(dateToSqlDateString(toUtcMidnight(dia))) }}
                    modifiersClassNames={{
                        marcado:
                            'after:pointer-events-none after:absolute after:bottom-0.5 after:left-1/2 after:z-20 after:size-1.5 after:-translate-x-1/2 after:rounded-full after:bg-green-500',
                    }}
                    onSelect={(date) => {
                        if (!date) return;
                        onChange(toUtcMidnight(date));
                        setOpen(false);
                    }}
                />
                {(leyendaMarcados || (onClear && value)) && (
                    <div className="flex items-center justify-between gap-2 border-t px-3 py-2 text-xs text-muted-foreground">
                        {leyendaMarcados && (
                            <span className="flex items-center gap-1.5">
                                <span className="size-1.5 rounded-full bg-green-500" aria-hidden="true" />
                                {leyendaMarcados}
                            </span>
                        )}
                        {onClear && value && (
                            <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() => {
                                    onClear();
                                    setOpen(false);
                                }}
                            >
                                Quitar fecha
                            </Button>
                        )}
                    </div>
                )}
            </PopoverContent>
        </Popover>
    );
}
