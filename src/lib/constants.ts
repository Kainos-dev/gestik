// src/lib/constants.ts
export const ESTADO_STYLES: Record<
  string,
  { label: string; className: string }
> = {
  // Cobros programados (todavía sin cargo)
  PROGRAMADO: {
    label: "Programado",
    className: "border-dashed text-muted-foreground",
  },
  ANTICIPO_PARCIAL: {
    label: "Anticipo Parcial",
    className: "bg-purple-100 text-purple-700 border-purple-200",
  },
  ANTICIPADO: {
    label: "Cobrado por Anticipado",
    className: "bg-green-100 text-green-700 border-green-200",
  },
  // Cliente / Servicio
  ACTIVO: {
    label: "Activo",
    className: "bg-green-100 text-green-700 border-green-200",
  },
  PAUSADO: {
    label: "Desactivado",
    className: "bg-yellow-100 text-yellow-700 border-yellow-200",
  },
  FINALIZADO: {
    label: "Finalizado",
    className: "bg-gray-100 text-gray-600 border-gray-200",
  },

  // Pago / Cargo
  PENDIENTE: {
    label: "Pendiente",
    className: "bg-yellow-100 text-yellow-700 border-yellow-200",
  },
  PARCIAL: {
    label: "Parcial",
    className: "bg-blue-100 text-blue-700 border-blue-200",
  },
  PAGADO: {
    label: "Cobrado",
    className: "bg-green-100 text-green-700 border-green-200",
  },
  VENCIDO: {
    label: "Vencido",
    className: "bg-red-100 text-red-700 border-red-200",
  },

  // Servicio (estado de pago calculado, ver calcularEstadoPagoServicio)
  AL_DIA: {
    label: "Al Día",
    className: "bg-green-100 text-green-700 border-green-200",
  },
  ATRASADO: {
    label: "Atrasado",
    className: "bg-red-100 text-red-700 border-red-200",
  },

  // Deuda (estado calculado, ver calcularEstadoDeuda)
  ACTIVA: {
    label: "Activa",
    className: "bg-blue-100 text-blue-700 border-blue-200",
  },
  SALDADA: {
    label: "Saldada",
    className: "bg-green-100 text-green-700 border-green-200",
  },

  // Ingresos extraordinarios
  ANULADO: {
    label: "Anulado",
    className: "bg-gray-100 text-gray-600 border-gray-200",
  },
  SIN_VENCIMIENTO: {
    label: "Sin Vencimiento",
    className: "border-dashed text-muted-foreground",
  },
};

export const TIPO_SERVICIO_LABELS: Record<string, string> = {
  DESARROLLO_WEB: "Desarrollo Web",
  MARKETING: "Marketing",
  HOSTING: "Hosting",
  SEO: "SEO",
  DISENO: "Diseño",
  MANTENIMIENTO: "Mantenimiento",
  OTRO: "Otro",
};

// "Día de cobro" de un servicio recurrente (servicios.vence_fin_de_mes, que
// es un boolean: el form lo muestra como un Select con estas dos opciones).
export const FRECUENCIA_LABELS: Record<string, string> = {
  UNICO: "Único",
  MENSUAL: "Mensual",
  ANUAL: "Anual",
};

// Gastos fijos tienen una tercera frecuencia (MENSUAL_30_DIAS) que servicios
// no tiene, así que necesitan etiquetas propias que dejen clara la diferencia
// entre las dos variantes mensuales.
export const FRECUENCIA_GASTO_LABELS: Record<string, string> = {
  MENSUAL: "Mensual (mismo día)",
  MENSUAL_30_DIAS: "Mensual (30 días)",
  ANUAL: "Anual",
};

export const METODO_PAGO_LABELS: Record<string, string> = {
  TRANSFERENCIA: 'Transferencia',
  EFECTIVO: 'Efectivo',
  MERCADO_PAGO: 'Mercado Pago',
  TARJETA: 'Tarjeta',
  OTRO: 'Otro',
};

export const CATEGORIA_GASTO_LABELS: Record<string, string> = {
  SOFTWARE: 'Software',
  HOSTING: 'Hosting',
  EQUIPAMIENTO: 'Equipamiento',
  MARKETING: 'Marketing',
  IMPUESTOS: 'Impuestos',
  OFICINA: 'Oficina',
  OTRO: 'Otros',
};
export const MODALIDAD_PAGO_LABELS: Record<string, string> = {
  AUTOMATICO: 'Débito Automático',
  MANUAL: 'Pago Manual',
};
export const ORIGEN_FONDOS_LABELS: Record<string, string> = {
  CUENTA: 'Mercado Pago',
  CAJA_AHORRO: 'Efectivo',
  ARQ: 'ARQ',
  // Cuenta independiente de Efectivo (que en la base sigue siendo CAJA_AHORRO).
  AHORRO: 'Caja de Ahorro',
};
