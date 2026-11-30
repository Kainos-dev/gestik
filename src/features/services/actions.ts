// src/features/servicios/actions.ts
"use server";

import { pool } from "@/lib/db";
import { revalidatePath } from "next/cache";
import { ServicioSchema, ServicioInput } from "./schema";
import { calcularProximoVencimiento, calcularVencimientoCargo, ultimoDiaDelMes } from "./services";

export async function crearServicio(data: ServicioInput) {
  const parsed = ServicioSchema.parse(data);
  const proximoVencimiento = calcularProximoVencimiento(
    parsed.fechaInicio,
    parsed.frecuencia,
    parsed.venceFinDeMes,
  );

  const { rows: clienteRows } = await pool.query(
    `SELECT modalidad_pago FROM clientes WHERE id = $1`,
    [parsed.clienteId],
  );
  const modalidadPago = clienteRows[0]?.modalidad_pago ?? 'POSPAGO';

  const { rows } = await pool.query(
    `INSERT INTO servicios (cliente_id, tipo, nombre_personalizado, precio, moneda, frecuencia, fecha_inicio, proximo_vencimiento, vence_fin_de_mes)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING id`,
    [
      parsed.clienteId,
      parsed.tipo,
      parsed.nombrePersonalizado ?? null,
      parsed.precio,
      parsed.moneda,
      parsed.frecuencia,
      parsed.fechaInicio,
      proximoVencimiento,
      parsed.venceFinDeMes,
    ],
  );

  // El primer período también genera su cargo, igual que "Renovar" hará con
  // los siguientes — el vencimiento depende de la modalidad de pago del
  // cliente (ver calcularVencimientoCargo).
  const vencimientoCargo = calcularVencimientoCargo(parsed.fechaInicio, proximoVencimiento, modalidadPago);
  await pool.query(
    `INSERT INTO cargos (cliente_id, servicio_id, periodo, vencimiento, monto, moneda)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [parsed.clienteId, rows[0].id, parsed.fechaInicio, vencimientoCargo, parsed.precio, parsed.moneda],
  );

  revalidatePath('/clientes-y-servicios');
  revalidatePath("/pagos");
  revalidatePath("/gestion");
}

export async function editarServicio(id: string, data: ServicioInput) {
  const parsed = ServicioSchema.parse(data);

  const { rows } = await pool.query(
    `SELECT s.frecuencia, s.fecha_inicio, s.proximo_vencimiento, s.precio, s.moneda, s.vence_fin_de_mes, s.estado, c.modalidad_pago
     FROM servicios s JOIN clientes c ON c.id = s.cliente_id
     WHERE s.id = $1`,
    [id],
  );
  const actual = rows[0];

  // Sólo recalculamos el próximo vencimiento si cambió lo que determina el
  // ciclo (frecuencia o fecha de inicio). Si sólo se edita precio/tipo/moneda/
  // estado, el próximo vencimiento —que puede haber avanzado por renovaciones
  // desde que se creó el servicio— queda intacto: de lo contrario cada edición
  // lo pisaba con "fecha_inicio + 1 ciclo", perdiendo todo el historial de
  // renovaciones (y confundiendo al cron de renovación automática).
  const cambioCiclo =
    !actual ||
    parsed.frecuencia !== actual.frecuencia ||
    parsed.fechaInicio.getTime() !== new Date(actual.fecha_inicio).getTime();

  let proximoVencimiento = cambioCiclo
    ? calcularProximoVencimiento(parsed.fechaInicio, parsed.frecuencia, parsed.venceFinDeMes)
    : actual.proximo_vencimiento;

  // Al pasar a "vence el último día del mes" sin tocar el ciclo: los
  // siguientes vencimientos ya salen a fin de mes solos (ver
  // calcularProximoVencimiento), pero en un cliente ANTICIPADO el cargo vence
  // el mismo día que arranca su período (= proximo_vencimiento), así que ése
  // se corre al último día de su propio mes — ej. un 15/11 pasa a 30/11. En
  // POSPAGO no hace falta: el próximo cargo ya va a vencer a fin del mes
  // siguiente.
  if (
    !cambioCiclo &&
    parsed.venceFinDeMes &&
    !actual.vence_fin_de_mes &&
    actual.modalidad_pago === 'ANTICIPADO' &&
    proximoVencimiento
  ) {
    const p = new Date(proximoVencimiento);
    proximoVencimiento = ultimoDiaDelMes(p.getUTCFullYear(), p.getUTCMonth());
  }

  await pool.query(
    `UPDATE servicios
     SET tipo = $1, nombre_personalizado = $2, precio = $3, moneda = $4, frecuencia = $5,
         fecha_inicio = $6, proximo_vencimiento = $7, estado = COALESCE($8, estado),
         vence_fin_de_mes = $10, updated_at = now()
     WHERE id = $9`,
    [
      parsed.tipo,
      parsed.nombrePersonalizado ?? null,
      parsed.precio,
      parsed.moneda,
      parsed.frecuencia,
      parsed.fechaInicio,
      proximoVencimiento,
      parsed.estado,
      id,
      parsed.venceFinDeMes,
    ],
  );

  // Si cambió precio o moneda, actualiza los cargos de este servicio que
  // todavía no están 100% cubiertos (PENDIENTE o PARCIAL, sin importar si ya
  // tienen algo de pago aplicado): sin eso, un ajuste de precio quedaba
  // invisible en "Cobros" hasta la próxima renovación, mostrando el monto
  // viejo aunque el servicio ya tuviera el nuevo — incluso con un pago
  // parcial ya registrado, el cliente sigue debiendo la diferencia contra
  // el precio vigente. Sólo el cargo ya cobrado al 100% queda intacto a
  // propósito, para no reescribir bajo qué monto se cerró ese pago.
  if (actual && (parsed.precio !== Number(actual.precio) || parsed.moneda !== actual.moneda)) {
    await pool.query(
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
         WHERE c.servicio_id = $1
       )
       UPDATE cargos
       SET monto = $2, moneda = $3, updated_at = now()
       FROM acumulado a, pagado p
       WHERE cargos.id = a.id
         AND LEAST(a.monto, GREATEST(0, p.total_pagado - (a.acumulado_hasta_este - a.monto))) < a.monto`,
      [id, parsed.precio, parsed.moneda],
    );
  }

  // Al dar de baja un servicio (pasar de ACTIVO a PAUSADO o FINALIZADO) se
  // borran sus cargos que todavía no vencieron y no tienen nada de pago
  // aplicado (mismo cálculo en cascada que getCargos): el cargo del período
  // en curso se genera al arrancar ese período, así que sin esto un servicio
  // pausado a mitad de mes igual dejaba un cobro pendiente para el mes
  // siguiente. Los cargos ya vencidos o con un pago parcial se conservan,
  // porque eso sí es plata que el cliente debe.
  if (actual?.estado === 'ACTIVO' && parsed.estado && parsed.estado !== 'ACTIVO') {
    await pool.query(
      `WITH pagado AS (
         SELECT COALESCE(SUM(monto), 0) AS total_pagado FROM pagos WHERE servicio_id = $1
       ),
       acumulado AS (
         SELECT c.id, c.monto, c.vencimiento,
           SUM(c.monto) OVER (
             ORDER BY c.periodo, c.created_at, c.id
             ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
           ) AS acumulado_hasta_este
         FROM cargos c
         WHERE c.servicio_id = $1
       )
       DELETE FROM cargos
       USING acumulado a, pagado p
       WHERE cargos.id = a.id
         AND a.vencimiento > CURRENT_DATE
         AND p.total_pagado <= a.acumulado_hasta_este - a.monto`,
      [id],
    );
  }

  revalidatePath('/clientes-y-servicios');
  revalidatePath("/pagos");
  revalidatePath("/gestion");
}


// Genera el cargo del período vigente de "servicio" (fila cruda de la tabla,
// snake_case, con "modalidad_pago" del cliente sumado por JOIN en los
// callers) y avanza su proximo_vencimiento. Compartido entre la renovación
// manual (un ciclo) y la automática (posible catch-up de varios ciclos).
async function renovarUnCiclo(servicio: {
  id: string;
  cliente_id: string;
  proximo_vencimiento: Date | null;
  fecha_inicio: Date;
  frecuencia: import('./types').FrecuenciaServicio;
  vence_fin_de_mes: boolean;
  modalidad_pago: import('@/features/clients/types').ModalidadPago;
  moneda: import('@/lib/moneda').Moneda;
}, precio: number): Promise<Date> {
  const fechaBase = servicio.proximo_vencimiento ?? servicio.fecha_inicio;
  const nuevoVencimiento = calcularProximoVencimiento(
    new Date(fechaBase),
    servicio.frecuencia,
    servicio.vence_fin_de_mes,
  )!;

  // 1. Genera el cargo correspondiente a este período, con el precio vigente
  //    al renovar (si se editó, se copia acá para siempre, igual que ya pasa
  //    con cualquier cargo) y el vencimiento según la modalidad de pago del
  //    cliente (ver calcularVencimientoCargo).
  const vencimientoCargo = calcularVencimientoCargo(new Date(fechaBase), nuevoVencimiento, servicio.modalidad_pago);
  await pool.query(
    `INSERT INTO cargos (cliente_id, servicio_id, periodo, vencimiento, monto, moneda)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [servicio.cliente_id, servicio.id, fechaBase, vencimientoCargo, precio, servicio.moneda]
  );

  // 2. Avanza el vencimiento del servicio al siguiente ciclo, y si el precio
  //    cambió lo actualiza para que los próximos ciclos también lo usen
  await pool.query(
    `UPDATE servicios SET proximo_vencimiento = $1, precio = $2, updated_at = now() WHERE id = $3`,
    [nuevoVencimiento, precio, servicio.id],
  );

  return nuevoVencimiento;
}

export async function renovarServicio(servicioId: string, nuevoPrecio?: number) {
  const { rows } = await pool.query(
    `SELECT s.*, c.modalidad_pago FROM servicios s
     JOIN clientes c ON c.id = s.cliente_id
     WHERE s.id = $1`,
    [servicioId],
  );
  const servicio = rows[0];
  if (!servicio || servicio.frecuencia === 'UNICO') return;
  if (servicio.estado !== 'ACTIVO') return;
  if (nuevoPrecio !== undefined && !(nuevoPrecio > 0)) {
    throw new Error('El precio debe ser mayor a 0');
  }

  const precio = nuevoPrecio ?? Number(servicio.precio);
  await renovarUnCiclo(servicio, precio);

  revalidatePath('/clientes-y-servicios');
  revalidatePath('/pagos');
  revalidatePath('/gestion');
}

// Se llama desde el cron diario (/api/cron/renovar-servicios): recorre todo
// servicio ACTIVO, recurrente, cuyo próximo vencimiento ya llegó, y genera
// el/los cargo(s) correspondientes. Si el cron estuvo caído más de un ciclo,
// "hace catch-up" generando un cargo por cada período atrasado en vez de
// saltear los que se perdieron (tope de 24 ciclos por las dudas, para no
// colgarse si algo quedó mal configurado).
const MAX_CICLOS_CATCH_UP = 24;

export async function renovarServiciosVencidos() {
  const { rows } = await pool.query(
    `SELECT s.*, c.modalidad_pago FROM servicios s
     JOIN clientes c ON c.id = s.cliente_id
     WHERE s.estado = 'ACTIVO' AND s.frecuencia != 'UNICO' AND s.proximo_vencimiento <= now()`
  );

  let cargosCreados = 0;
  const errores: { servicioId: string; error: string }[] = [];
  const renovados: string[] = [];

  for (const servicio of rows) {
    try {
      const precio = Number(servicio.precio);
      let vencimiento = new Date(servicio.proximo_vencimiento);
      let ciclos = 0;

      while (vencimiento.getTime() <= Date.now() && ciclos < MAX_CICLOS_CATCH_UP) {
        vencimiento = await renovarUnCiclo({ ...servicio, proximo_vencimiento: vencimiento }, precio);
        cargosCreados++;
        ciclos++;
      }

      if (ciclos > 0) renovados.push(servicio.id);
    } catch (err) {
      errores.push({ servicioId: servicio.id, error: err instanceof Error ? err.message : String(err) });
    }
  }

  if (cargosCreados > 0) {
    revalidatePath('/clientes-y-servicios');
    revalidatePath('/pagos');
    revalidatePath('/gestion');
  }

  return { renovados: renovados.length, cargosCreados, errores };
}