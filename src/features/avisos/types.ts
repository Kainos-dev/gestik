import type { OrigenFondos } from '@/features/gastos/types';
import type { SaldoArq } from '@/features/balance-mensual/arq';
import type { CotizacionCripto } from '@/lib/cotizacion-cripto';
import type { Moneda } from '@/lib/moneda';

export type NivelAviso = 'ATENCION' | 'URGENTE';

interface AvisoBase {
    // Identifica el asunto: siempre la misma mientras no se resuelva.
    clave: string;
    nivel: NivelAviso;
    titulo: string;
    // Resumen en texto, para el historial y una futura mensajería. Sólo cambia
    // si cambia el asunto (no incluye, por ejemplo, cuántos días faltan).
    detalle: string;
}

export interface ServicioVencido {
    servicioId: string;
    nombre: string;
    moneda: Moneda;
    vencido: number;
    pendiente: number; // todo lo que debe el servicio, también lo que no venció: el monto sugerido
    cargos: { id: string; vencimiento: string; monto: number; saldo: number }[]; // sólo los vencidos
}

/** Un cliente con cargos vencidos, de uno o más servicios. */
export interface AvisoCobro extends AvisoBase {
    tipo: 'COBRO';
    clienteId: string;
    clienteColor: string;
    totales: { moneda: Moneda; monto: number }[]; // lo vencido, sin mezclar monedas
    servicios: ServicioVencido[];
}

/** Un vencimiento sin pagar de un gasto fijo manual. */
export interface AvisoPago extends AvisoBase {
    tipo: 'PAGO';
    gastoFijoId: string;
    vencimiento: string; // "YYYY-MM-DD"
    monto: number;
    moneda: Moneda;
    numeroCuota: number | null;
    cuotas: number | null;
    origenFondos: OrigenFondos;
}

export interface DebitoProyectado {
    nombre: string;
    fecha: string; // "YYYY-MM-DD"
    monto: number; // en la moneda del aviso
    saldo: number; // lo que quedaría después
    cubierto: boolean;
}

/**
 * Una cuenta que no alcanza para sus débitos automáticos. ARQ es una sola, en
 * dólares: suma los USDC y lo que se puede convertir de los pesos (ver arq.ts).
 */
export interface AvisoSaldo extends AvisoBase {
    tipo: 'SALDO';
    cuenta: OrigenFondos;
    moneda: Moneda;
    // null = no se puede comprobar (falta una cotización o el saldo inicial).
    situacion: {
        saldo: number; // en ARQ, la capacidad estimada en dólares
        negativo: boolean; // un débito automático ya la dejó sin fondos
        faltante7: number;
        faltante30: number;
        debitos: DebitoProyectado[]; // los de los próximos 30 días
        // Sólo en ARQ: de qué sale la estimación.
        arq: (SaldoArq & { cotizacion: CotizacionCripto }) | null;
    } | null;
}

export type Aviso = AvisoCobro | AvisoPago | AvisoSaldo;

export interface Avisos {
    pendientes: Aviso[]; // lo único que cuenta el menú
    proximos: AvisoPago[]; // pagos manuales de hoy y los próximos días: no suman
    calculadoAt: number; // para quedarse siempre con el cálculo más nuevo
}

export interface AvisoResuelto {
    id: string;
    titulo: string;
    detalle: string;
    abiertoAt: Date;
    resueltoAt: Date;
}
