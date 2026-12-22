// src/features/clientes/queries.ts
import { pool } from '@/lib/db';
import { Cliente, mapCliente } from './types';

export async function getClientes(): Promise<Cliente[]> {
    // Los eliminados (borrado lógico) no aparecen en ninguna vista normal.
    const { rows } = await pool.query('SELECT * FROM clientes WHERE eliminado_at IS NULL ORDER BY nombre ASC');
    return rows.map(mapCliente);
}

export async function getClienteById(id: string): Promise<Cliente | null> {
    const { rows } = await pool.query('SELECT * FROM clientes WHERE id = $1 AND eliminado_at IS NULL', [id]);
    return rows[0] ? mapCliente(rows[0]) : null;
}