// src/features/servicios/queries.ts
import { pool } from "@/lib/db";
import { sqlPeriodos } from "@/features/vigencia/db";
import { Servicio, mapServicio } from "./types";

// Lo que mapServicio necesita además de s.*: las fechas date como texto (van después
// de s.* para pisar la versión Date), los períodos en que estuvo desactivado y
// los vencimientos de sus cargos.
const COLUMNAS = `s.*, s.fecha_fin::text AS fecha_fin, s.cobrar_desde::text AS cobrar_desde,
       ${sqlPeriodos("servicio_id", "s.id")} AS periodos,
       (SELECT MAX(g.vencimiento) FROM cargos g WHERE g.servicio_id = s.id) AS ultimo_vencimiento,
       ARRAY(SELECT to_char(g.vencimiento AT TIME ZONE 'UTC', 'YYYY-MM-DD')
             FROM cargos g WHERE g.servicio_id = s.id ORDER BY 1) AS vencimientos`;

// Listado global (para /servicios) con el nombre del cliente vía JOIN
export async function getServicios(): Promise<Servicio[]> {
  const { rows } = await pool.query(
    `SELECT ${COLUMNAS}, c.nombre AS cliente_nombre, c.color AS cliente_color
     FROM servicios s
     JOIN clientes c ON c.id = s.cliente_id
     ORDER BY c.nombre`,
  );
  // Por próxima renovación real (calculada, no la columna guardada); los que no tienen, al final.
  const orden = (s: Servicio) => s.proximoCobro?.getTime() ?? Infinity;
  return rows.map(mapServicio).sort((a, b) => (orden(a) === orden(b) ? 0 : orden(a) - orden(b)));
}

// Servicios de un cliente puntual (para el tab "Servicios" del detalle de cliente)
export async function getServiciosByCliente(
  clienteId: string,
): Promise<Servicio[]> {
  const { rows } = await pool.query(
    `SELECT ${COLUMNAS} FROM servicios s WHERE s.cliente_id = $1 ORDER BY s.fecha_inicio DESC`,
    [clienteId],
  );
  return rows.map(mapServicio);
}

export async function getServicioById(id: string): Promise<Servicio | null> {
  const { rows } = await pool.query(
    `SELECT ${COLUMNAS}, c.nombre AS cliente_nombre, c.color AS cliente_color
     FROM servicios s
     JOIN clientes c ON c.id = s.cliente_id
     WHERE s.id = $1`,
    [id],
  );
  return rows[0] ? mapServicio(rows[0]) : null;
}
