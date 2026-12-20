// src/features/clientes/queries.ts
import { pool } from '@/lib/db';
import { Cliente, mapCliente } from './types';
import type { ResumenEliminacion } from './eliminacion';

export async function getClientes(): Promise<Cliente[]> {
    // Los eliminados (borrado lógico) no aparecen en ninguna vista normal.
    const { rows } = await pool.query('SELECT * FROM clientes WHERE eliminado_at IS NULL ORDER BY nombre ASC');
    return rows.map(mapCliente);
}

export interface ClienteEliminado {
    id: string; // del registro de eliminación
    clienteId: string;
    nombre: string;
    empresa: string | null;
    color: string;
    motivo: string | null;
    eliminadoAt: Date;
    resumen: ResumenEliminacion;
}

export async function getClientesEliminados(): Promise<ClienteEliminado[]> {
    const { rows } = await pool.query(
        `SELECT e.id, e.cliente_id, c.nombre, c.empresa, c.color, e.motivo, e.eliminado_at, e.resumen
         FROM clientes_eliminados e JOIN clientes c ON c.id = e.cliente_id
         WHERE e.restaurado_at IS NULL AND c.eliminado_at IS NOT NULL
         ORDER BY e.eliminado_at DESC`
    );
    return rows.map((r) => ({
        id: r.id,
        clienteId: r.cliente_id,
        nombre: r.nombre,
        empresa: r.empresa,
        color: r.color,
        motivo: r.motivo,
        eliminadoAt: r.eliminado_at,
        resumen: r.resumen,
    }));
}

export async function getClienteById(id: string): Promise<Cliente | null> {
    const { rows } = await pool.query('SELECT * FROM clientes WHERE id = $1 AND eliminado_at IS NULL', [id]);
    return rows[0] ? mapCliente(rows[0]) : null;
}