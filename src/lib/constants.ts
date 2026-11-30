// src/lib/constants.ts
export const ESTADO_STYLES: Record<
  string,
  { label: string; className: string }
> = {
  // Cliente / Servicio
  ACTIVO: {
    label: "Activo",
    className: "bg-green-100 text-green-700 border-green-200",
  },
  PAUSADO: {
    label: "Pausado",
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
    label: "Pagado",
    className: "bg-green-100 text-green-700 border-green-200",
  },
  VENCIDO: {
    label: "Vencido",
    className: "bg-red-100 text-red-700 border-red-200",
  },

  // Gasto fijo (estado de pago calculado, ver calcularEstadoPagoGastoFijo)
  AL_DIA: {
    label: "Al día",
    className: "bg-green-100 text-green-700 border-green-200",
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
export const DIA_DE_COBRO_LABELS: Record<string, string> = {
  MISMO_DIA: 'El mismo día que la fecha de inicio',
  FIN_DE_MES: 'El último día de cada mes',
};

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

// Versión corta para columnas de tabla; MODALIDAD_PAGO_LABELS_DETALLE trae
// la explicación completa para el formulario de alta/edición de cliente.
export const MODALIDAD_PAGO_LABELS: Record<string, string> = {
  ANTICIPADO: 'Anticipado',
  POSPAGO: 'Pospago',
};

export const MODALIDAD_PAGO_LABELS_DETALLE: Record<string, string> = {
  ANTICIPADO: 'Anticipado — paga antes de trabajar el mes',
  POSPAGO: 'Pospago — paga al finalizar o durante el mes',
};

export const CATEGORIA_GASTO_LABELS: Record<string, string> = {
  SOFTWARE: 'Software',
  HOSTING: 'Hosting',
  EQUIPAMIENTO: 'Equipamiento',
  MARKETING: 'Marketing',
  IMPUESTOS: 'Impuestos',
  OFICINA: 'Oficina',
  OTRO: 'Otro',
};
export const ORIGEN_FONDOS_LABELS: Record<string, string> = {
  CUENTA: 'Mercado Pago',
  CAJA_AHORRO: 'Caja de Ahorro',
  ARQ: 'ARQ',
};
