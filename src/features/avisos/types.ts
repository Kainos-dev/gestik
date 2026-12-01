import type { OrigenFondos } from '@/features/gastos/types';
import type { Moneda } from '@/lib/moneda';

export type NivelAviso = 'ATENCION' | 'URGENTE';
export type MonedaSaldo = 'ARS' | 'USDC';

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
    monto: number; // en la moneda de la cuenta
    saldo: number; // el que quedaría después
}

/** Una cuenta (y moneda) que no alcanza para sus débitos automáticos. */
export interface AvisoSaldo extends AvisoBase {
    tipo: 'SALDO';
    cuenta: OrigenFondos;
    moneda: MonedaSaldo;
    // null = no se puede comprobar (falta una cotización o el saldo inicial).
    situacion: {
        saldo: number;
        negativo: boolean; // un débito automático ya la dejó en negativo
        faltante7: number;
        faltante30: number;
        debitos: DebitoProyectado[]; // los de los próximos 30 días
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
