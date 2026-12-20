// src/features/servicios/queries.ts
import { cache } from "react";
import { pool, type Consultable } from "@/lib/db";
import { sqlPeriodos } from "@/features/vigencia/db";
import { Servicio, mapServicio } from "./types";

// Lo que mapServicio necesita además de s.*: las fechas date como texto (van después
// de s.* para pisar la versión Date), los períodos en que estuvo desactivado y
// sus cargos, con cuánto se cobró de cada uno (los pagos del servicio cubren
// primero el más viejo, igual que getCargos en cargos/queries.ts).
const COLUMNAS = `s.*, s.fecha_fin::text AS fecha_fin, s.cobrar_desde::text AS cobrar_desde,
       ${sqlPeriodos("servicio_id", "s.id")} AS periodos,
       (SELECT MAX(g.vencimiento) FROM cargos g WHERE g.retirado_at IS NULL AND g.servicio_id = s.id) AS ultimo_vencimiento,
       GREATEST(0, (SELECT COALESCE(SUM(p.monto), 0) FROM pagos p WHERE p.servicio_id = s.id)
                 - (SELECT COALESCE(SUM(g.monto), 0) FROM cargos g WHERE g.retirado_at IS NULL AND g.servicio_id = s.id)) AS saldo_a_favor,
       COALESCE((SELECT json_agg(json_build_object(
                          'periodo', to_char(g.periodo AT TIME ZONE 'UTC', 'YYYY-MM-DD'),
                          'vencimiento', to_char(g.vencimiento AT TIME ZONE 'UTC', 'YYYY-MM-DD'),
                          'monto', g.monto,
                          'monto_cubierto', LEAST(g.monto, GREATEST(0, g.pagado - (g.acumulado - g.monto)))))
                 FROM (SELECT o.periodo, o.vencimiento, o.monto,
                              SUM(o.monto) OVER (
                                ORDER BY o.periodo, o.created_at, o.id
                                ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
                              ) AS acumulado,
                              (SELECT COALESCE(SUM(p.monto), 0) FROM pagos p WHERE p.servicio_id = s.id) AS pagado
                       FROM cargos o WHERE o.retirado_at IS NULL AND o.servicio_id = s.id) g), '[]'::json) AS cargos`;

// Listado global (para /servicios) con el nombre del cliente vía JOIN
export async function getServicios(db: Consultable = pool): Promise<Servicio[]> {
  const { rows } = await db.query(
    `SELECT ${COLUMNAS}, c.nombre AS cliente_nombre, c.color AS cliente_color
     FROM servicios s
     JOIN clientes c ON c.id = s.cliente_id
     WHERE c.eliminado_at IS NULL AND s.convertido_at IS NULL
     ORDER BY c.nombre`,
  );
  // Por próxima renovación real (calculada, no la columna guardada); los que no tienen, al final.
  const orden = (s: Servicio) => s.proximoCobro?.getTime() ?? Infinity;
  return rows.map(mapServicio).sort((a, b) => (orden(a) === orden(b) ? 0 : orden(a) - orden(b)));
}

/** Los mismos datos para todo lo que se arma en una misma visita (menú y página). */
export const getServiciosDelRequest = cache(() => getServicios());

// Servicios de un cliente puntual (para el tab "Servicios" del detalle de cliente)
export async function getServiciosByCliente(
  clienteId: string,
): Promise<Servicio[]> {
  const { rows } = await pool.query(
    `SELECT ${COLUMNAS} FROM servicios s WHERE s.cliente_id = $1 AND s.convertido_at IS NULL ORDER BY s.fecha_inicio DESC`,
    [clienteId],
  );
  return rows.map(mapServicio);
}

export async function getServicioById(id: string): Promise<Servicio | null> {
  const { rows } = await pool.query(
    `SELECT ${COLUMNAS}, c.nombre AS cliente_nombre, c.color AS cliente_color
     FROM servicios s
     JOIN clientes c ON c.id = s.cliente_id
     WHERE s.id = $1 AND c.eliminado_at IS NULL AND s.convertido_at IS NULL`,
    [id],
  );
  return rows[0] ? mapServicio(rows[0]) : null;
}
