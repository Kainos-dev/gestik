// src/app/(dashboard)/pagos/page.tsx
// La ruta sigue siendo /pagos, pero en la app la sección se llama "Ingresos"
// (dinero recibido de clientes), igual que en el menú lateral.
import { getPagos, getPagosAnulados } from '@/features/pagos/queries';
import { getClientes } from '@/features/clients/queries';
import { getCargosDelRequest } from '@/features/cargos/queries';
import { getServiciosDelRequest } from '@/features/services/queries';
import { cobrosProgramados } from '@/features/avisos/motor';
import { hoyEnArgentina } from '@/features/services/calendario';
import { nombreServicio } from '@/features/cargos/services';
import { getCobrosExtraordinariosAnulados, getIngresosExtraordinariosDelRequest } from '@/features/ingresos-extraordinarios/queries';
import { IngresosExtraordinariosPanel } from '@/features/ingresos-extraordinarios/components/ingresos-extraordinarios-panel';
import { PagosRecibidosPanel } from '@/features/pagos/components/pagos-recibidos-panel';
import { CargosTable } from '@/features/cargos/components/cargos-table';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';


export default async function PagosPage() {
    const [pagos, anulados, clientes, cargos, servicios, extraordinarios, extraordinariosAnulados] = await Promise.all([
        getPagos(),
        getPagosAnulados(),
        getClientes(),
        getCargosDelRequest(),
        getServiciosDelRequest(),
        getIngresosExtraordinariosDelRequest(),
        getCobrosExtraordinariosAnulados(),
    ]);
    const programados = cobrosProgramados(cargos, servicios, hoyEnArgentina());

    return (
        <div className="space-y-4">
            <h1 className="text-2xl font-semibold">Ingresos</h1>

            <Tabs defaultValue="cargos">
                <TabsList>
                    <TabsTrigger value="cargos">Cargos</TabsTrigger>
                    <TabsTrigger value="extraordinarios">Ingresos Extraordinarios</TabsTrigger>
                    <TabsTrigger value="recibidos">Ingresos Recibidos</TabsTrigger>
                </TabsList>

                <TabsContent value="cargos" className="space-y-4 pt-4">
                    <CargosTable cargos={cargos} programados={programados} clientes={clientes} extraordinarios={extraordinarios} />
                </TabsContent>

                <TabsContent value="extraordinarios" className="space-y-4 pt-4">
                    <IngresosExtraordinariosPanel
                        ingresos={extraordinarios}
                        servicios={servicios.map((s) => ({
                            id: s.id,
                            nombre: nombreServicio({ servicioTipo: s.tipo, servicioNombrePersonalizado: s.nombrePersonalizado }),
                            clienteNombre: s.clienteNombre ?? '—',
                            moneda: s.moneda,
                        }))}
                    />
                </TabsContent>

                <TabsContent value="recibidos" className="space-y-4 pt-4">
                    <PagosRecibidosPanel
                        pagos={pagos}
                        anulados={anulados}
                        clientes={clientes}
                        extraordinarios={extraordinarios}
                        extraordinariosAnulados={extraordinariosAnulados}
                    />
                </TabsContent>
            </Tabs>
        </div>
    );
}
