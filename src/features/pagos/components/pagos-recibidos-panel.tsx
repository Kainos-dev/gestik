// src/features/pagos/components/pagos-recibidos-panel.tsx
'use client';

import { useState } from 'react';
import { Pago, PagoAnulado } from '../types';
import { PagosTable, PagosAnuladosTable } from './pagos-table';
import { NuevoPagoDialog } from './nuevo-pago-dialog';
import { Cliente } from '@/features/clients/types';
import { ClienteColorDot } from '@/components/shared/cliente-color-dot';
import { BarraHerramientas, BotoneraVistas } from '@/components/shared/barra-herramientas';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { IngresoExtraordinario } from '@/features/ingresos-extraordinarios/types';
import type { CobroExtraordinarioAnulado } from '@/features/ingresos-extraordinarios/queries';
import {
    CobrosExtraordinariosAnuladosTable,
    CobrosExtraordinariosTable,
} from '@/features/ingresos-extraordinarios/components/cobros-extraordinarios-table';

type Vista = 'VIGENTES' | 'ANULADOS';
type Origen = 'TODOS' | 'SERVICIOS' | 'EXTRAORDINARIOS';
const ORIGENES: Record<Origen, string> = {
    TODOS: 'Todos los orígenes',
    SERVICIOS: 'Servicios',
    EXTRAORDINARIOS: 'Ingresos extraordinarios',
};
const TODOS_LOS_CLIENTES = 'TODOS';

// Filtra en el cliente (son pocas filas y ya vienen todas en una sola
// query): cambiar de cliente o de vista es instantáneo. El filtro vive en el
// estado del panel, así que se mantiene al editar, anular o restaurar
// (router.refresh() trae los datos nuevos sin desmontar el panel).
export function PagosRecibidosPanel({
    pagos,
    anulados,
    clientes,
    extraordinarios,
    extraordinariosAnulados,
}: {
    pagos: Pago[];
    anulados: PagoAnulado[];
    clientes: Cliente[];
    extraordinarios: IngresoExtraordinario[];
    extraordinariosAnulados: CobroExtraordinarioAnulado[];
}) {
    const [vista, setVista] = useState<Vista>('VIGENTES');
    const [origen, setOrigen] = useState<Origen>('TODOS');
    const [cliente, setCliente] = useState<string>(TODOS_LOS_CLIENTES);

    const deCliente = <T,>(lista: T[], clienteId: (x: T) => string) =>
        cliente === TODOS_LOS_CLIENTES ? lista : lista.filter((x) => clienteId(x) === cliente);
    const pagosVisibles = deCliente(pagos, (p) => p.clienteId);
    const anuladosVisibles = deCliente(anulados, (a) => a.pago.clienteId);

    // Sólo clientes con algún ingreso (vigente o anulado): elegir uno sin ingresos no mostraría nada.
    const clientesConCobros = clientes.filter(
        (c) => pagos.some((p) => p.clienteId === c.id) || anulados.some((a) => a.pago.clienteId === c.id)
    );
    const etiquetaCliente = (id: string | null) => {
        const c = id && id !== TODOS_LOS_CLIENTES ? clientes.find((x) => x.id === id) : undefined;
        return c ? (
            <span className="flex items-center gap-2">
                <ClienteColorDot color={c.color} nombre={c.nombre} />
                {c.nombre}
            </span>
        ) : (
            'Todos los clientes'
        );
    };

    // Un cliente elegido sólo tiene ingresos por servicios: los extraordinarios no tienen cliente.
    const hayCliente = cliente !== TODOS_LOS_CLIENTES;
    const veServicios = origen !== 'EXTRAORDINARIOS';
    const veExtraordinarios = origen !== 'SERVICIOS' && !hayCliente;
    const cobrosExtraordinarios = extraordinarios.filter((i) => i.estado !== 'ANULADO').reduce((n, i) => n + i.cobros.length, 0);
    const cantidadVigentes = (veServicios ? pagosVisibles.length : 0) + (veExtraordinarios ? cobrosExtraordinarios : 0);
    const cantidadAnulados = (veServicios ? anuladosVisibles.length : 0) + (veExtraordinarios ? extraordinariosAnulados.length : 0);

    const VISTAS: { value: Vista; label: string; cantidad: number }[] = [
        { value: 'VIGENTES', label: 'Vigentes', cantidad: cantidadVigentes },
        { value: 'ANULADOS', label: 'Anulados', cantidad: cantidadAnulados },
    ];

    return (
        <div className="space-y-3">
            <BarraHerramientas
                filtros={
                    <>
                        <BotoneraVistas etiqueta="Vista de ingresos" vistas={VISTAS} actual={vista} onChange={setVista} />
                        <Select value={origen} onValueChange={(value) => setOrigen((value as Origen) ?? 'TODOS')}>
                            <SelectTrigger aria-label="Filtrar por origen" className="w-full sm:w-56">
                                <SelectValue>{(value: string | null) => ORIGENES[(value as Origen) ?? 'TODOS']}</SelectValue>
                            </SelectTrigger>
                            <SelectContent>
                                {(Object.keys(ORIGENES) as Origen[]).map((o) => (
                                    <SelectItem key={o} value={o}>{ORIGENES[o]}</SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                        <Select value={cliente} onValueChange={(value) => setCliente(value ?? TODOS_LOS_CLIENTES)}>
                            <SelectTrigger aria-label="Filtrar por cliente" className="w-full sm:w-56">
                                <SelectValue>{(value: string | null) => etiquetaCliente(value)}</SelectValue>
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value={TODOS_LOS_CLIENTES}>Todos los clientes</SelectItem>
                                {clientesConCobros.map((c) => (
                                    <SelectItem key={c.id} value={c.id}>
                                        <span className="flex items-center gap-2">
                                            <ClienteColorDot color={c.color} nombre={c.nombre} />
                                            {c.nombre}
                                        </span>
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </>
                }
                acciones={
                    <NuevoPagoDialog
                        clientes={clientes}
                        // Con un cliente elegido, el ingreso nuevo arranca con ese cliente (se puede cambiar).
                        clienteIdInicial={cliente === TODOS_LOS_CLIENTES ? undefined : cliente}
                    />
                }
            />

            {vista === 'VIGENTES' ? (
                <>
                    {veServicios && (
                        <section className="space-y-2">
                            {origen === 'TODOS' && !hayCliente && <h2 className="text-sm font-medium text-muted-foreground">Ingresos por Servicios</h2>}
                            <PagosTable pagos={pagosVisibles} clientes={clientes} />
                        </section>
                    )}
                    {veExtraordinarios && (
                        <section className="space-y-2">
                            {origen === 'TODOS' && <h2 className="text-sm font-medium text-muted-foreground">Ingresos Extraordinarios</h2>}
                            <CobrosExtraordinariosTable ingresos={extraordinarios} />
                        </section>
                    )}
                </>
            ) : (
                <>
                    <p className="text-sm text-muted-foreground">
                        Ingresos anulados: no cuentan en saldos, cuenta ni balances, pero conservan sus datos y su cotización
                        original y se pueden restaurar.
                    </p>
                    {veServicios && (
                        <section className="space-y-2">
                            {origen === 'TODOS' && !hayCliente && <h2 className="text-sm font-medium text-muted-foreground">Ingresos por Servicios</h2>}
                            <PagosAnuladosTable anulados={anuladosVisibles} />
                        </section>
                    )}
                    {veExtraordinarios && (
                        <section className="space-y-2">
                            {origen === 'TODOS' && <h2 className="text-sm font-medium text-muted-foreground">Ingresos Extraordinarios</h2>}
                            <CobrosExtraordinariosAnuladosTable anulados={extraordinariosAnulados} />
                        </section>
                    )}
                </>
            )}
        </div>
    );
}
