import type { OrigenFondos } from '@/features/gastos/types';
import type { SaldoArq } from '@/features/balance-mensual/arq';
import type { CotizacionCripto } from '@/lib/cotizacion-cripto';
import type { Moneda } from '@/lib/moneda';
import type { IngresoExtraordinario } from '@/features/ingresos-extraordinarios/types';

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

export interface CobroDeAviso {
    clave: string; // identifica el cobro, antes y después de que se cree su cargo
    vencimiento: string; // "YYYY-MM-DD"
    monto: number;
    saldo: number; // lo que falta cobrar
    programado: boolean; // todavía no tiene cargo: el cron lo crea el día que vence
}

export interface ServicioPorCobrar {
    servicioId: string;
    nombre: string;
    moneda: Moneda;
    total: number; // lo que falta de los cobros de este aviso
    // Monto sugerido al registrar un ingreso. null = antes hay que cobrar lo que
    // está en Pendientes: un ingreso cubre primero lo más viejo.
    sugerido: number | null;
    cobros: CobroDeAviso[];
}

/** Lo que falta cobrar de un cliente, de uno o más servicios. */
export interface AvisoCobro extends AvisoBase {
    tipo: 'COBRO';
    clienteId: string;
    clienteColor: string;
    totales: { moneda: Moneda; monto: number }[]; // sin mezclar monedas
    servicios: ServicioPorCobrar[];
}

/**
 * Lo que falta cobrar de un ingreso extraordinario (pago único o cuotas). Va con
 * los cobros pero no tiene cliente ni servicio. Un ingreso sin vencimiento nunca
 * genera uno: no se atrasa.
 */
export interface AvisoCobroExtraordinario extends AvisoBase {
    // En la tabla avisos se guarda como COBRO (ver sincronizar.ts); acá es aparte para no mezclar la forma.
    tipo: 'EXTRAORDINARIO';
    ingreso: IngresoExtraordinario;
    moneda: Moneda;
    total: number; // lo que falta de las cuotas de este aviso
    cuotas: { numero: number; total: number | null; vencimiento: string; monto: number; saldo: number }[];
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
    sePuedePagar: boolean; // por adelantado, sólo el próximo (ver vencimientos.ts)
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
        faltante: number; // para los débitos de los próximos días (DIAS_ANTICIPACION)
        faltante30: number;
        debitos: DebitoProyectado[]; // los de los próximos 30 días
        // Sólo en ARQ: de qué sale la estimación.
        arq: (SaldoArq & { cotizacion: CotizacionCripto }) | null;
    } | null;
}

export type Aviso = AvisoCobro | AvisoCobroExtraordinario | AvisoPago | AvisoSaldo;

/** Una obligación de Próximos, para saber si se resuelve antes de pasar a Pendientes. */
export interface ObligacionProxima {
    clave: string;
    tipo: 'COBRO' | 'PAGO';
    titulo: string;
    detalle: string;
}

export interface Avisos {
    // Vencidos, hasta 5 días antes, y saldos que no alcanzan: lo único que cuenta el menú.
    pendientes: Aviso[];
    // Obligaciones que vencen más adelante. Nunca débitos automáticos ni saldos.
    proximos: (AvisoCobro | AvisoCobroExtraordinario | AvisoPago)[];
    // Sólo para el historial (ver sincronizar.ts).
    seguimiento: {
        proximas: ObligacionProxima[];
        resueltas: string[]; // claves de lo que ya está cobrado o pagado
    };
    calculadoAt: number; // para quedarse siempre con el cálculo más nuevo
}

export interface AvisoResuelto {
    id: string;
    titulo: string;
    detalle: string;
    abiertoAt: Date;
    resueltoAt: Date;
}
