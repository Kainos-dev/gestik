// src/features/vigencia/periodos.ts
// Períodos en los que un servicio o un gasto fijo estuvo desactivado (lógica
// pura, sin base de datos). Desactivar es temporal y no tiene nada que ver con
// la fecha de finalización, que es definitiva.
//
// Desactivar o reactivar no mueve la programación: cada obligación conserva su
// fecha y sólo se saltean las que caen dentro de un período.
import { formatDate } from '@/lib/utils';

export interface PeriodoDesactivado {
    desde: string; // "YYYY-MM-DD", primer día desactivado
    hasta: string | null; // día de la reactivación, ya activo; null = sigue desactivado
}

export type EstadoVigencia = 'ACTIVO' | 'PAUSADO' | 'FINALIZADO';

export interface Vigencia {
    estado: EstadoVigencia; // lo guardado
    estadoEfectivo: EstadoVigencia; // lo que se muestra (ver estadoEfectivo en services/calendario.ts)
    fechaFin: string | null;
    periodos: PeriodoDesactivado[];
}

export function desactivadoEn(periodos: PeriodoDesactivado[], dia: string): boolean {
    return periodos.some((p) => p.desde <= dia && (p.hasta === null || dia < p.hasta));
}

/** El período en curso: sin reactivar, o con la reactivación programada para más adelante. */
export function periodoEnCurso(periodos: PeriodoDesactivado[], hoy: string): PeriodoDesactivado | undefined {
    return periodos.find((p) => p.hasta === null || p.hasta > hoy);
}

/** Primer día que se puede elegir para desactivar: los períodos no se superponen. */
export function desactivableDesde(periodos: PeriodoDesactivado[]): string | null {
    return periodos.reduce<string | null>((max, p) => (p.hasta && (!max || p.hasta > max) ? p.hasta : max), null);
}

/**
 * Primer día que se puede elegir para reactivar: el de la desactivación. Si se
 * pausó o finalizó a mano no se sabe desde cuándo, así que sólo desde hoy.
 */
export function reactivableDesde({ estado, periodos }: Pick<Vigencia, 'estado' | 'periodos'>, hoy: string): string {
    const enCurso = periodoEnCurso(periodos, hoy);
    return estado === 'ACTIVO' && enCurso ? enCurso.desde : hoy;
}

function esFecha(dia: string): boolean {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) return false;
    const fecha = new Date(`${dia}T00:00:00Z`);
    return !Number.isNaN(fecha.getTime()) && fecha.toISOString().startsWith(dia);
}

export function errorAlDesactivar(vigencia: Vigencia, desde: string, hoy: string): string | null {
    if (!esFecha(desde)) return 'Elegí una fecha válida.';
    if (vigencia.estadoEfectivo !== 'ACTIVO') return 'Sólo se puede desactivar si está activo.';
    if (desde > hoy) return 'La fecha de desactivación no puede ser posterior a hoy.';
    const minimo = desactivableDesde(vigencia.periodos);
    if (minimo && desde < minimo) {
        return `Se reactivó el ${formatDate(minimo)}: elegí esa fecha o una posterior.`;
    }
    return null;
}

export function errorAlReactivar(vigencia: Vigencia, fecha: string, hoy: string): string | null {
    if (!esFecha(fecha)) return 'Elegí una fecha válida.';
    if (vigencia.estadoEfectivo === 'ACTIVO') return 'Ya está activo.';
    const { fechaFin } = vigencia;
    if (fechaFin && (fechaFin < hoy || fecha > fechaFin)) {
        return `Su fecha de finalización es el ${formatDate(fechaFin)}. Para reactivarlo después, primero cambiala desde Editar.`;
    }
    const minimo = reactivableDesde(vigencia, hoy);
    if (fecha < minimo) return `La fecha de reactivación no puede ser anterior al ${formatDate(minimo)}.`;
    return null;
}

/**
 * Períodos que quedan al reactivar en "fecha". Si se pausó o finalizó a mano no
 * hay ninguno en curso: se agrega uno hasta la reactivación, que empieza hoy o,
 * si es anterior, en la primera obligación pendiente (para no generarla).
 */
export function periodosAlReactivar(
    periodos: PeriodoDesactivado[],
    fecha: string,
    hoy: string,
    primeraSinGenerar: string | null
): PeriodoDesactivado[] {
    const enCurso = periodoEnCurso(periodos, hoy);
    if (enCurso) return periodos.map((p) => (p === enCurso ? { ...p, hasta: fecha } : p));
    const desde = primeraSinGenerar && primeraSinGenerar < hoy ? primeraSinGenerar : hoy;
    return [...periodos, { desde, hasta: fecha }];
}
