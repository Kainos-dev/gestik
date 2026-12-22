// src/features/clients/eliminacion.ts
// Tipos y cálculo del impacto de eliminar un cliente. La eliminación es lógica:
// nada se borra, así que se puede deshacer (ver actions-eliminacion.ts).
import type { Consultable } from '@/lib/db';
import { nombreServicio } from '@/features/cargos/services';
import type { Moneda } from '@/lib/moneda';

export interface MontoPorMoneda {
    moneda: Moneda;
    monto: number;
}

export interface ResumenEliminacion {
    clienteNombre: string;
    servicios: { id: string; nombre: string; estado: string; precio: number; moneda: Moneda; frecuencia: string }[];
    cargos: {
        pendientes: number; // cantidad de cargos con algo sin cobrar
        pendienteMonto: MontoPorMoneda[];
        facturadoMonto: MontoPorMoneda[];
        cobradoMonto: MontoPorMoneda[];
    };
    // Ingresos reales registrados: lo que se saca del cálculo y vuelve a cada cuenta.
    cobros: {
        cantidad: number;
        porCuenta: { cuenta: string; moneda: Moneda; monto: number }[];
    };
    // Lo que dejaría de proyectarse por mes (servicios activos recurrentes).
    proyeccionMensual: MontoPorMoneda[];
    // Cobros pendientes o programados que hoy generarían avisos.
    avisos: number;
}

const centavos = (n: number) => Math.round(n * 100) / 100;

/** Sólo lee. Se usa para mostrar el resumen y, dentro de la transacción, para guardarlo. */
export async function calcularResumenEliminacion(db: Consultable, clienteId: string): Promise<ResumenEliminacion | null> {
    const { rows: [cliente] } = await db.query(`SELECT nombre FROM clientes WHERE id = $1 AND eliminado_at IS NULL`, [clienteId]);
    if (!cliente) return null;

    const { rows: servicios } = await db.query(
        `SELECT s.id, s.tipo::text AS tipo, s.nombre_personalizado, s.estado::text AS estado,
                s.precio::float8 AS precio, s.moneda::text AS moneda, s.frecuencia::text AS frecuencia,
                COALESCE((SELECT SUM(c.monto) FROM cargos c WHERE c.servicio_id = s.id AND c.retirado_at IS NULL), 0)::float8 AS facturado,
                COALESCE((SELECT SUM(p.monto) FROM pagos p WHERE p.servicio_id = s.id), 0)::float8 AS cobrado,
                (SELECT COUNT(*) FROM cargos c WHERE c.servicio_id = s.id AND c.retirado_at IS NULL)::int AS cantidad_cargos
         FROM servicios s WHERE s.cliente_id = $1 AND s.convertido_at IS NULL ORDER BY s.created_at`,
        [clienteId]
    );
    const { rows: cobros } = await db.query(
        `SELECT cuenta_destino::text AS cuenta, COALESCE(moneda_pago, moneda)::text AS moneda,
                SUM(COALESCE(monto_pagado, monto))::float8 AS monto, COUNT(*)::int AS cantidad
         FROM pagos WHERE cliente_id = $1 GROUP BY 1, 2 ORDER BY 1, 2`,
        [clienteId]
    );

    const sumar = (filas: { moneda: Moneda; monto: number }[]): MontoPorMoneda[] =>
        (['ARS', 'USD'] as Moneda[])
            .map((moneda) => ({
                moneda,
                monto: centavos(filas.filter((f) => f.moneda === moneda).reduce((t, f) => t + f.monto, 0)),
            }))
            .filter((m) => m.monto > 0);

    // Lo pendiente se calcula por servicio: lo cobrado de más de uno no cubre a otro.
    const pendiente = servicios.map((s) => ({ moneda: s.moneda as Moneda, monto: Math.max(0, s.facturado - s.cobrado) }));
    const recurrentes = servicios.filter((s) => s.estado === 'ACTIVO' && s.frecuencia !== 'UNICO');

    return {
        clienteNombre: cliente.nombre,
        servicios: servicios.map((s) => ({
            id: s.id,
            nombre: nombreServicio({ servicioTipo: s.tipo, servicioNombrePersonalizado: s.nombre_personalizado }),
            estado: s.estado,
            precio: s.precio,
            moneda: s.moneda,
            frecuencia: s.frecuencia,
        })),
        cargos: {
            pendientes: servicios.filter((s) => s.facturado - s.cobrado > 0.005).length,
            pendienteMonto: sumar(pendiente),
            facturadoMonto: sumar(servicios.map((s) => ({ moneda: s.moneda as Moneda, monto: s.facturado }))),
            cobradoMonto: sumar(servicios.map((s) => ({ moneda: s.moneda as Moneda, monto: Math.min(s.cobrado, s.facturado) }))),
        },
        cobros: {
            cantidad: cobros.reduce((t, c) => t + c.cantidad, 0),
            porCuenta: cobros.map((c) => ({ cuenta: c.cuenta, moneda: c.moneda, monto: centavos(c.monto) })),
        },
        proyeccionMensual: sumar(recurrentes.map((s) => ({ moneda: s.moneda as Moneda, monto: s.precio }))),
        avisos: recurrentes.length + servicios.filter((s) => s.facturado - s.cobrado > 0.005).length,
    };
}

export interface ResumenRestauracion {
    clienteNombre: string;
    eliminadoAt: string;
    // Lo que vuelve a contar en cada cuenta (mismo efecto que se revirtió al eliminar).
    cobros: { cantidad: number; porCuenta: { cuenta: string; moneda: Moneda; monto: number }[] };
    cargosQueVuelven: number;
    // Servicios que vuelven a funcionar desde hoy, sin cargos por el tiempo eliminado.
    serviciosQueReanudan: { id: string; nombre: string }[];
    // Siguen como estaban: desactivados, pausados, finalizados o convertidos.
    serviciosQueSiguenInactivos: { id: string; nombre: string; motivo: string }[];
}

/** Sólo lee. Cuáles servicios reanudan se decide acá y se aplica igual en restaurarCliente. */
export async function calcularResumenRestauracion(db: Consultable, clienteId: string, hoy: string): Promise<ResumenRestauracion | null> {
    const { rows: [log] } = await db.query(
        `SELECT e.id, e.cargos_retirados, e.eliminado_at::text AS eliminado_at, c.nombre
         FROM clientes_eliminados e JOIN clientes c ON c.id = e.cliente_id
         WHERE e.cliente_id = $1 AND e.restaurado_at IS NULL`,
        [clienteId]
    );
    if (!log) return null;
    const { rows: cobros } = await db.query(
        `SELECT datos->>'cuenta_destino' AS cuenta, COALESCE(datos->>'moneda_pago', datos->>'moneda') AS moneda,
                SUM(COALESCE((datos->>'monto_pagado')::numeric, (datos->>'monto')::numeric))::float8 AS monto, COUNT(*)::int AS cantidad
         FROM registros_anulados WHERE cliente_eliminado_id = $1 AND tabla = 'pagos' AND restaurado_at IS NULL
         GROUP BY 1, 2 ORDER BY 1, 2`,
        [log.id]
    );
    const { rows: servicios } = await db.query(
        `SELECT s.id, s.tipo::text AS tipo, s.nombre_personalizado, s.estado::text AS estado, s.convertido_at IS NOT NULL AS convertido,
                EXISTS (SELECT 1 FROM periodos_desactivacion pd
                        WHERE pd.servicio_id = s.id AND (pd.hasta IS NULL OR pd.hasta > $2::date)) AS desactivado
         FROM servicios s WHERE s.cliente_id = $1 ORDER BY s.created_at`,
        [clienteId, hoy]
    );
    const nombre = (s: { tipo: string; nombre_personalizado: string | null }) =>
        nombreServicio({ servicioTipo: s.tipo, servicioNombrePersonalizado: s.nombre_personalizado });
    const reanudan = servicios.filter((s) => !s.convertido && s.estado === 'ACTIVO' && !s.desactivado);
    return {
        clienteNombre: log.nombre,
        eliminadoAt: log.eliminado_at,
        cobros: {
            cantidad: cobros.reduce((t, c) => t + c.cantidad, 0),
            porCuenta: cobros.map((c) => ({ cuenta: c.cuenta, moneda: c.moneda, monto: centavos(c.monto) })),
        },
        cargosQueVuelven: Array.isArray(log.cargos_retirados) ? log.cargos_retirados.length : 0,
        serviciosQueReanudan: reanudan.map((s) => ({ id: s.id, nombre: nombre(s) })),
        serviciosQueSiguenInactivos: servicios
            .filter((s) => !reanudan.includes(s))
            .map((s) => ({
                id: s.id,
                nombre: nombre(s),
                motivo: s.convertido ? 'convertido en ingreso extraordinario' : s.estado !== 'ACTIVO' || s.desactivado ? 'estaba desactivado' : '',
            })),
    };
}
