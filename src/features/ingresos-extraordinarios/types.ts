// src/features/ingresos-extraordinarios/types.ts
import type { Moneda } from '@/lib/moneda';
import type { OrigenFondos } from '@/features/gastos/types';
import type { CategoriaIngresoExtraordinario, ModalidadIngreso } from './schema';

export interface CuotaExtraordinaria {
    id: string;
    numero: number;
    fecha: string; // "YYYY-MM-DD"
    monto: number;
    // Se calculan en JS con la cascada de cobros (ver services.ts), no se guardan.
    cubierto: number;
    restante: number;
    // Pesos por dólar con que esta cuota entra en las proyecciones (1 si es ARS).
    tipoCambio: number | null;
    cotizacionEstimada: boolean;
}

export interface CobroExtraordinario {
    id: string;
    ingresoId: string;
    fecha: string; // "YYYY-MM-DD"
    monto: number;
    moneda: Moneda;
    tipoCambio: number | null;
    cuentaDestino: OrigenFondos;
    notas: string | null;
    pagoOrigenId: string | null;
    // Sólo en cobros que vienen de un servicio convertido y se recibieron en otra moneda que la acreditada.
    montoRecibido: number | null;
    monedaRecibida: Moneda | null;
    createdAt: Date;
    version: string; // updated_at como texto, para detectar ediciones simultáneas
}

export type EstadoIngresoExtraordinario = 'PENDIENTE' | 'PARCIAL' | 'SALDADO' | 'VENCIDO' | 'ANULADO';

export interface IngresoExtraordinario {
    id: string;
    persona: string;
    concepto: string;
    categoria: CategoriaIngresoExtraordinario;
    montoTotal: number;
    moneda: Moneda;
    modalidad: ModalidadIngreso;
    notas: string | null;
    servicioOrigenId: string | null;
    createdAt: Date;
    anuladoAt: Date | null;
    anuladoMotivo: string | null;
    version: string;
    cuotas: CuotaExtraordinaria[];
    cobros: CobroExtraordinario[]; // del más viejo al más nuevo
    // Calculados:
    cobrado: number;
    restante: number;
    estado: EstadoIngresoExtraordinario;
    proximoVencimiento: string | null; // primera cuota con saldo
    cuotasCobradas: number;
    cuotasTotales: number;
}
