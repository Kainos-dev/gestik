// src/features/services/actions.ts
"use server";

import type { PoolClient } from "pg";
import { pool } from "@/lib/db";
import { archivarRetiroCargos, MOTIVO_RETIRO_AUTOMATICO } from "@/features/cargos/db";
import { revalidatePath } from "next/cache";
import { refrescarAvisos } from "@/features/avisos/refrescar";
import { ServicioSchema, ServicioInput } from "./schema";
import {
  CalendarioServicio,
  hoyEnArgentina,
  primerCobro,
  periodoQueTermina,
  estadoEfectivo,
  proximoCobroSinCargo,
  proximoVencimientoAlEditar,
  seReactiva,
  siguienteCobro,
} from "./calendario";
import type { ResultadoServicio } from "./types";
import { guardarReactivacion, insertarPeriodo, leerPeriodos } from "@/features/vigencia/db";
import { errorAlDesactivar, errorAlReactivar, type Vigencia } from "@/features/vigencia/periodos";
import { dateToSqlDateString } from "@/lib/utils";

function revalidarServicios() {
  revalidatePath("/clientes-y-servicios");
  revalidatePath("/pagos");
  revalidatePath("/gestion");
  revalidatePath("/dashboard");
  refrescarAvisos();
}

async function enTransaccion<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const resultado = await fn(client);
    await client.query("COMMIT");
    return resultado;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

// Bloquea el servicio y recién después lee sus cargos: así el cron y
// una edición simultánea no pueden generar dos veces el mismo cobro.
async function bloquearServicio(client: PoolClient, id: string) {
  const { rows } = await client.query(
    `SELECT s.*, s.fecha_fin::text AS fecha_fin, s.cobrar_desde::text AS cobrar_desde
     FROM servicios s WHERE s.id = $1 FOR UPDATE`,
    [id],
  );
  const servicio = rows[0];
  if (!servicio) return null;

  const { rows: cargos } = await client.query(
    `SELECT MAX(vencimiento) AS ultimo FROM cargos WHERE retirado_at IS NULL AND servicio_id = $1`,
    [id],
  );
  const calendario: CalendarioServicio = {
    fechaInicio: servicio.fecha_inicio,
    frecuencia: servicio.frecuencia,
    venceFinDeMes: servicio.vence_fin_de_mes,
    proximoVencimiento: servicio.proximo_vencimiento,
    ultimoVencimiento: cargos[0].ultimo,
    fechaFin: servicio.fecha_fin,
    cobrarDesde: servicio.cobrar_desde,
    periodos: await leerPeriodos(client, "servicio_id", id),
  };
  return { servicio, calendario };
}

function vigenciaDe({ servicio, calendario }: NonNullable<Awaited<ReturnType<typeof bloquearServicio>>>, hoy: string): Vigencia {
  const { fechaFin, periodos } = calendario;
  return {
    estado: servicio.estado,
    estadoEfectivo: estadoEfectivo(servicio.estado, fechaFin, hoy, periodos),
    fechaFin,
    periodos,
  };
}

export async function crearServicio(data: ServicioInput): Promise<ResultadoServicio> {
  // Un servicio nuevo siempre se cobra el día en que empieza cada período.
  const parsed = { ...ServicioSchema.parse(data), venceFinDeMes: false };
  const cobro = primerCobro(parsed);

  await enTransaccion(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO servicios (cliente_id, tipo, nombre_personalizado, precio, moneda, frecuencia, fecha_inicio, proximo_vencimiento, vence_fin_de_mes, fecha_fin)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::date)
       RETURNING id`,
      [
        parsed.clienteId,
        parsed.tipo,
        parsed.nombrePersonalizado ?? null,
        parsed.precio,
        parsed.moneda,
        parsed.frecuencia,
        parsed.fechaInicio,
        siguienteCobro(cobro, parsed),
        parsed.venceFinDeMes,
        parsed.fechaFin,
      ],
    );

    // El primer período también genera su cargo, que vence al comenzar.
    await client.query(
      `INSERT INTO cargos (cliente_id, servicio_id, periodo, vencimiento, monto, moneda)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [parsed.clienteId, rows[0].id, parsed.fechaInicio, cobro, parsed.precio, parsed.moneda],
    );
  });

  revalidarServicios();
  return { ok: true };
}

export async function editarServicio(
  id: string,
  data: ServicioInput,
  conservarCargosPosteriores = false,
): Promise<ResultadoServicio> {
  const datos = ServicioSchema.parse(data);

  const resultado = await enTransaccion(async (client): Promise<ResultadoServicio> => {
    let bloqueado = await bloquearServicio(client, id);
    if (!bloqueado) return { ok: false, error: "El servicio ya no existe" };
    const { servicio: actual } = bloqueado;
    // El día de cobro no se elige: se conserva el que ya tenía.
    const parsed = { ...datos, venceFinDeMes: actual.vence_fin_de_mes as boolean };

    // Cambiar la fecha de finalización nunca borra cargos: si alguno ya
    // generado queda después, se avisa y sólo se guarda con confirmación.
    if (parsed.fechaFin && parsed.fechaFin !== actual.fecha_fin && !conservarCargosPosteriores) {
      const { rows } = await client.query(
        `SELECT id, to_char(vencimiento AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS vencimiento, monto, moneda
         FROM cargos
         WHERE retirado_at IS NULL AND servicio_id = $1 AND (vencimiento AT TIME ZONE 'UTC')::date > $2::date
         ORDER BY vencimiento`,
        [id, parsed.fechaFin],
      );
      if (rows.length > 0) {
        return {
          ok: false,
          error: "Hay cargos ya generados después de la fecha de finalización",
          cargosPosteriores: rows.map((r) => ({ ...r, monto: Number(r.monto) })),
        };
      }
    }

    // Al reabrir uno que había terminado por su fecha de finalización, sólo
    // se cobra desde hoy (inclusive). Antes se genera lo que le correspondía
    // hasta esa fecha y todavía faltaba.
    const hoy = hoyEnArgentina();
    const { periodos } = bloqueado.calendario;
    const reactiva = seReactiva(
      { estado: actual.estado, fechaFin: actual.fecha_fin, periodos },
      { estado: parsed.estado ?? actual.estado, fechaFin: parsed.fechaFin, periodos },
      hoy,
    );
    if (reactiva) {
      const hasta = new Date();
      let ciclos = 0;
      while (ciclos < MAX_CICLOS_CATCH_UP && (await generarProximoCobro(client, id, hasta))) ciclos++;
      bloqueado = (await bloquearServicio(client, id))!;
    }

    await client.query(
      `UPDATE servicios
       SET tipo = $1, nombre_personalizado = $2, precio = $3, moneda = $4, frecuencia = $5,
           fecha_inicio = $6, proximo_vencimiento = $7, estado = COALESCE($8, estado),
           vence_fin_de_mes = $10, fecha_fin = $11::date,
           cobrar_desde = COALESCE($12::date, cobrar_desde), updated_at = now()
       WHERE id = $9`,
      [
        parsed.tipo,
        parsed.nombrePersonalizado ?? null,
        parsed.precio,
        parsed.moneda,
        parsed.frecuencia,
        parsed.fechaInicio,
        proximoVencimientoAlEditar(bloqueado.calendario, parsed),
        parsed.estado,
        id,
        parsed.venceFinDeMes,
        parsed.fechaFin,
        reactiva ? hoy : null,
      ],
    );

    // Si cambió precio o moneda, actualiza los cargos de este servicio que
    // todavía no están 100% cubiertos (PENDIENTE o PARCIAL, sin importar si ya
    // tienen algo de pago aplicado): sin eso, un ajuste de precio quedaba
    // invisible en "Ingresos" hasta la próxima renovación, mostrando el monto
    // viejo aunque el servicio ya tuviera el nuevo — incluso con un pago
    // parcial ya registrado, el cliente sigue debiendo la diferencia contra
    // el precio vigente. Sólo el cargo ya cobrado al 100% queda intacto a
    // propósito, para no reescribir bajo qué monto se cerró ese pago.
    if (parsed.precio !== Number(actual.precio) || parsed.moneda !== actual.moneda) {
      await client.query(
        `WITH pagado AS (
           SELECT COALESCE(SUM(monto), 0) AS total_pagado FROM pagos WHERE servicio_id = $1
         ),
         acumulado AS (
           SELECT c.id, c.monto,
             SUM(c.monto) OVER (
               ORDER BY c.periodo, c.created_at, c.id
               ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
             ) AS acumulado_hasta_este
           FROM cargos c
           WHERE c.retirado_at IS NULL AND c.servicio_id = $1
         )
         UPDATE cargos
         SET monto = $2, moneda = $3, updated_at = now()
         FROM acumulado a, pagado p
         WHERE cargos.id = a.id
           AND LEAST(a.monto, GREATEST(0, p.total_pagado - (a.acumulado_hasta_este - a.monto))) < a.monto`,
        [id, parsed.precio, parsed.moneda],
      );
    }

    // Finalizar a mano nunca borra cargos: se informa cuántos impagos quedan
    // por vencer, para gestionarlos a mano (ver quitarCargo en cargos/actions.ts).
    if (actual.estado !== "FINALIZADO" && parsed.estado === "FINALIZADO") {
      const { rows } = await client.query(
        `WITH pagado AS (
           SELECT COALESCE(SUM(monto), 0) AS total_pagado FROM pagos WHERE servicio_id = $1
         ),
         acumulado AS (
           SELECT c.vencimiento,
             SUM(c.monto) OVER (
               ORDER BY c.periodo, c.created_at, c.id
               ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
             ) AS acumulado_hasta_este
           FROM cargos c
           WHERE c.retirado_at IS NULL AND c.servicio_id = $1
         )
         SELECT COUNT(*)::int AS cantidad
         FROM acumulado a, pagado p
         WHERE (a.vencimiento AT TIME ZONE 'UTC')::date >= $2::date
           AND p.total_pagado < a.acumulado_hasta_este`,
        [id, hoy],
      );
      return { ok: true, cargosConservados: rows[0].cantidad };
    }

    return { ok: true };
  });

  if (resultado.ok) revalidarServicios();
  return resultado;
}

/**
 * Desactiva el servicio desde "desde" (inclusive, nunca posterior a hoy). Los
 * cobros de ese día en adelante no se generan ni se proyectan; los anteriores
 * sí, aunque el cron todavía no los haya generado. Los cargos notificados
 * requieren confirmación para conservarlos o retirarlos.
 */
export async function desactivarServicio(
  id: string,
  desde: string,
  conservarCargosPosteriores = false,
  retiro?: { motivo?: string; cargos: { id: string; monto: number; moneda: string; fecha: string }[] },
): Promise<ResultadoServicio> {
  // El motivo es opcional: sin él, el historial guarda una descripción automática.
  const motivoEscrito = typeof retiro?.motivo === 'string' ? retiro.motivo.trim() : '';
  const motivo = motivoEscrito || MOTIVO_RETIRO_AUTOMATICO;
  if (retiro && (motivoEscrito.length > 500 || !Array.isArray(retiro.cargos))) {
    return { ok: false, error: "El motivo no puede superar los 500 caracteres" };
  }

  const resultado = await enTransaccion(async (client): Promise<ResultadoServicio> => {
    if (retiro) {
      await client.query("SET LOCAL lock_timeout = '5s'");
      await client.query("LOCK TABLE pagos IN SHARE MODE");
    }
    const bloqueado = await bloquearServicio(client, id);
    if (!bloqueado) return { ok: false, error: "El servicio ya no existe" };
    const hoy = hoyEnArgentina();
    const error = errorAlDesactivar(vigenciaDe(bloqueado, hoy), desde, hoy);
    if (error) return { ok: false, error };

    if (!conservarCargosPosteriores || retiro) {
      const { rows } = await client.query(
        `WITH activos AS (
           SELECT c.*, SUM(c.monto) OVER (
             ORDER BY c.periodo, c.created_at, c.id
             ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
           ) - c.monto AS anterior
           FROM cargos c WHERE c.servicio_id = $1 AND c.retirado_at IS NULL
         ), cobros AS (
           SELECT COALESCE(SUM(monto), 0) AS total FROM pagos WHERE servicio_id = $1
         )
         SELECT a.id, to_char(a.vencimiento AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS vencimiento,
                a.monto::float8, a.moneda,
                CASE
                  WHEN (a.periodo AT TIME ZONE 'UTC')::date < $2::date
                    THEN 'El período empezó antes de la desactivación'
                  WHEN cobros.total > a.anterior THEN 'Tiene cobros aplicados'
                  WHEN EXISTS (
                    SELECT 1 FROM pagos p WHERE p.cliente_id = a.cliente_id
                      AND p.moneda = a.moneda AND p.servicio_id IS NULL
                  ) THEN 'El cliente tiene cobros sin servicio asignado'
                END AS "impedimentoRetiro"
         FROM activos a CROSS JOIN cobros
         WHERE (a.vencimiento AT TIME ZONE 'UTC')::date >= $2::date
            OR (a.periodo AT TIME ZONE 'UTC')::date >= $2::date
         ORDER BY a.vencimiento, a.id`,
        [id, desde],
      );
      const coinciden = retiro && rows.length === retiro.cargos.length && rows.every((fila, i) => {
        const revisado = retiro.cargos[i];
        return fila.id === revisado?.id && fila.monto === revisado.monto &&
          fila.moneda === revisado.moneda && fila.vencimiento === revisado.fecha;
      });
      if (rows.length > 0 && (!coinciden || rows.some((fila) => fila.impedimentoRetiro))) {
        return {
          ok: false,
          error: "Revisá los cargos desde la fecha de desactivación",
          cargosPosteriores: rows,
        };
      }
      if (retiro && !coinciden) return { ok: false, error: "Los cargos cambiaron. Volvé a revisar la fecha." };
      if (retiro && rows.length > 0) {
        const ids = rows.map((fila) => fila.id);
        await archivarRetiroCargos(client, ids, motivo, desde);
        await client.query(
          `UPDATE cargos SET retirado_at = now() WHERE id = ANY($1::text[])`,
          [ids],
        );
        await client.query(
          `UPDATE servicios SET proximo_vencimiento = LEAST(proximo_vencimiento, $2::date::timestamp AT TIME ZONE 'UTC'),
                                updated_at = now()
           WHERE id = $1 AND frecuencia <> 'UNICO'`,
          [id, rows[0].vencimiento],
        );
      }
    }

    await insertarPeriodo(client, "servicio_id", id, { desde, hasta: null });
    return { ok: true };
  });

  if (resultado.ok) revalidarServicios();
  return resultado;
}

/**
 * Reactiva el servicio desde "fecha" (puede ser futura). La programación no
 * cambia: el próximo cobro es el primero que caiga en esa fecha o después. Si
 * la reactivación todavía no llegó, cambia su fecha.
 */
export async function reactivarServicio(id: string, fecha: string): Promise<ResultadoServicio> {
  const resultado = await enTransaccion(async (client): Promise<ResultadoServicio> => {
    const bloqueado = await bloquearServicio(client, id);
    if (!bloqueado) return { ok: false, error: "El servicio ya no existe" };
    const hoy = hoyEnArgentina();
    const error = errorAlReactivar(vigenciaDe(bloqueado, hoy), fecha, hoy);
    if (error) return { ok: false, error };

    const { calendario } = bloqueado;
    const pendiente = proximoCobroSinCargo({ ...calendario, fechaFin: null });
    await guardarReactivacion(client, "servicio_id", id, {
      periodos: calendario.periodos,
      fecha,
      hoy,
      primeraSinGenerar: pendiente && dateToSqlDateString(pendiente),
    });
    await client.query(`UPDATE servicios SET estado = 'ACTIVO', updated_at = now() WHERE id = $1`, [id]);
    return { ok: true };
  });

  if (resultado.ok) revalidarServicios();
  return resultado;
}

// Genera el cargo del próximo cobro que todavía no lo tiene y avanza
// proximo_vencimiento. Devuelve false si no corresponde generar ninguno: el
// servicio no está activo, terminó, o el cobro es posterior a "hasta". Uno
// desactivado sólo recibe los cobros anteriores que faltaban.
async function generarProximoCobro(client: PoolClient, servicioId: string, hasta: Date): Promise<boolean> {
  const bloqueado = await bloquearServicio(client, servicioId);
  if (!bloqueado || bloqueado.servicio.estado !== "ACTIVO") return false;
  const { servicio, calendario } = bloqueado;

  const cobro = proximoCobroSinCargo(calendario);
  if (!cobro || cobro > hasta) return false;

  // El cargo copia el precio vigente al generarse.
  await client.query(
    `INSERT INTO cargos (cliente_id, servicio_id, periodo, vencimiento, monto, moneda)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      servicio.cliente_id,
      servicio.id,
      servicio.cobra_al_finalizar ? periodoQueTermina(cobro, calendario) : cobro,
      cobro,
      servicio.precio,
      servicio.moneda,
    ],
  );
  await client.query(
    `UPDATE servicios SET proximo_vencimiento = $1, updated_at = now() WHERE id = $2`,
    [siguienteCobro(cobro, calendario), servicio.id],
  );
  return true;
}

// Se llama desde el cron diario (/api/cron/renovar-servicios): genera los
// cargos cuya fecha de cobro ya llegó. Si el cron estuvo caído más de un
// ciclo, genera uno por cada período atrasado (tope de 24 por las dudas). Un
// servicio que ya terminó igual recibe el último cobro que le correspondía si
// faltaba, pero nunca uno posterior a su fecha de finalización. No se filtra
// por proximo_vencimiento: la fecha real la calcula generarProximoCobro.
const MAX_CICLOS_CATCH_UP = 24;

export async function renovarServiciosVencidos() {
  const { rows } = await pool.query(
    // Ni los de un cliente eliminado ni los convertidos en ingreso extraordinario generan cargos.
    `SELECT s.id FROM servicios s JOIN clientes c ON c.id = s.cliente_id
     WHERE s.estado = 'ACTIVO' AND s.frecuencia != 'UNICO' AND c.eliminado_at IS NULL AND s.convertido_at IS NULL`,
  );
  const hasta = new Date();

  let cargosCreados = 0;
  let renovados = 0;
  const errores: { servicioId: string; error: string }[] = [];

  for (const { id } of rows) {
    let ciclos = 0;
    try {
      while (ciclos < MAX_CICLOS_CATCH_UP && (await enTransaccion((c) => generarProximoCobro(c, id, hasta)))) ciclos++;
    } catch (err) {
      errores.push({ servicioId: id, error: err instanceof Error ? err.message : String(err) });
    }
    cargosCreados += ciclos;
    if (ciclos > 0) renovados++;
  }

  if (cargosCreados > 0) revalidarServicios();

  return { renovados, cargosCreados, errores };
}
