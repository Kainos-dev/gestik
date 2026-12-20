import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { esCelular } from '@/lib/dispositivo';
import { getClientes } from '@/features/clients/queries';
import { getCargosDelRequest } from '@/features/cargos/queries';
import { filasDeCobros, filasDeIngresosExtraordinarios, ordenarCobros } from '@/features/cargos/filas';
import { getIngresosExtraordinariosDelRequest } from '@/features/ingresos-extraordinarios/queries';
import { getServiciosDelRequest } from '@/features/services/queries';
import { cobrosProgramados } from '@/features/avisos/motor';
import { getCantidadAvisos } from '@/features/avisos/cantidad';
import {
    getCajaDeAhorro,
    getEfectivo,
    getMovimientosCajaDeAhorro,
    getDisponibleEnCuenta,
    getMovimientosEfectivo,
    getMovimientosArq,
    getMovimientosCuenta,
    getSaldoArq,
} from '@/features/balance-mensual/queries';
import { capacidadArqUsd, redondearCapacidad } from '@/features/balance-mensual/arq';
import { getDeudas } from '@/features/deudas/queries';
import { getGastosFijosDelRequest } from '@/features/gastos/queries';
import { pagoARegistrar, pagosPendientes, sePuedePagar, sumarDias } from '@/features/gastos/vencimientos';
import { hoyEnArgentina } from '@/features/services/calendario';
import { actualizarCotizacionesBlue } from '@/lib/cotizacion-dolar';
import { getCotizacionCriptoDelRequest } from '@/lib/cotizacion-cripto';
import { PanelMovil } from '@/features/panel/components/panel-movil';

export default async function PanelPage() {
    // Sólo para celulares: en una computadora no existe como pantalla.
    if (!esCelular(await headers())) redirect('/dashboard');

    await actualizarCotizacionesBlue();
    const [
        clientes, cargos, servicios, gastosFijos, deudas, avisos, extraordinarios,
        mercadoPago, efectivo, cajaDeAhorro, arq, movimientosCuenta, movimientosEfectivo, movimientosCajaDeAhorro, movimientosArq, cotizacion,
    ] = await Promise.all([
        getClientes(),
        getCargosDelRequest(),
        getServiciosDelRequest(),
        getGastosFijosDelRequest(),
        getDeudas(),
        getCantidadAvisos(),
        getIngresosExtraordinariosDelRequest(),
        getDisponibleEnCuenta(),
        getEfectivo(),
        getCajaDeAhorro(),
        getSaldoArq(),
        getMovimientosCuenta(),
        getMovimientosEfectivo(),
        getMovimientosCajaDeAhorro(),
        getMovimientosArq(),
        getCotizacionCriptoDelRequest(),
    ]);

    const hoy = hoyEnArgentina();
    const cobros = ordenarCobros(
        [...filasDeCobros(cargos, cobrosProgramados(cargos, servicios, hoy)), ...filasDeIngresosExtraordinarios(extraordinarios, hoy)]
            .filter((f) => f.restante > 0)
    );
    // Lo pendiente (o por vencer en estos días) y, si no hay nada, el próximo
    // que se puede pagar por adelantado.
    const pagos = gastosFijos
        .flatMap((g) => {
            const cercanos = pagosPendientes(g, sumarDias(hoy, 5)).filter((p) => sePuedePagar(g, p.vencimiento, hoy));
            const proximo = cercanos.length ? null : pagoARegistrar(g, hoy);
            return (proximo ? [proximo] : cercanos).map((pago) => ({
                gastoFijoId: g.id,
                nombre: g.nombre,
                origenFondos: g.origenFondos,
                pago,
            }));
        })
        .sort((a, b) => a.pago.vencimiento.localeCompare(b.pago.vencimiento));
    const capacidad = capacidadArqUsd(arq, cotizacion?.venta ?? null);

    return (
        <PanelMovil
            hoy={hoy}
            avisos={avisos.cantidad}
            clientes={clientes}
            cobros={cobros}
            pagos={pagos}
            deudas={deudas.filter((d) => !d.eliminadaAt && d.montoTotal - d.montoRepuesto > 0.004)}
            saldos={{
                CUENTA: mercadoPago?.total ?? null,
                CAJA_AHORRO: efectivo?.total ?? null,
                AHORRO: cajaDeAhorro?.total ?? null,
                ARQ: arq,
                equivalenteUsd: capacidad === null ? null : redondearCapacidad(capacidad),
            }}
            movimientos={{ CUENTA: movimientosCuenta, CAJA_AHORRO: movimientosEfectivo, AHORRO: movimientosCajaDeAhorro, ARQ: movimientosArq }}
        />
    );
}
