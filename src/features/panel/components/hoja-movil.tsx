'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft, X } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';

const DESCARTAR = '¿Cerrar y descartar lo que cargaste?';

function crearEstadoDeHoja() {
    let sucio = false;
    let guardado = false;
    let cerrando = false;
    return {
        // Dos pedidos de cierre seguidos retrocederían dos veces y saldrían del panel.
        pedirCierre: () => !cerrando && (cerrando = true),
        seCancelo: () => void (cerrando = false),
        ensuciar: () => void (sucio = true),
        limpiar: () => void (sucio = false),
        guardar: () => void (guardado = true),
        guardado: () => guardado,
        // Hay algo cargado que se perdería.
        porPerderse: () => sucio && !guardado,
    };
}

/**
 * Pantalla completa para una operación del Panel Móvil. Se cierra con la X o con
 * el botón "atrás" del celular, y pregunta antes de perder datos cargados.
 * "guardado" cierra sin preguntar y actualiza saldos y avisos.
 */
export function HojaMovil({
    titulo,
    onCerrar,
    onVolver,
    children,
}: {
    titulo: string;
    onCerrar: () => void;
    onVolver?: () => void; // un paso atrás dentro de la misma hoja
    children: (guardado: () => void) => ReactNode;
}) {
    const router = useRouter();
    const [estado] = useState(crearEstadoDeHoja);

    useEffect(() => {
        // Una entrada en el historial para que "atrás" cierre la hoja y no salga del panel.
        if (!window.history.state?.hoja) window.history.pushState({ ...window.history.state, hoja: true }, '');
        function alVolver() {
            if (estado.porPerderse() && !window.confirm(DESCARTAR)) {
                window.history.pushState({ ...window.history.state, hoja: true }, '');
                estado.seCancelo();
                return;
            }
            estado.limpiar();
            onCerrar();
            if (estado.guardado()) router.refresh();
        }
        window.addEventListener('popstate', alVolver);
        return () => window.removeEventListener('popstate', alVolver);
    }, [estado, onCerrar, router]);

    const cerrar = useCallback(() => {
        if (estado.pedirCierre()) window.history.back();
    }, [estado]);
    const guardado = () => {
        estado.guardar();
        cerrar();
    };

    return (
        <Dialog open onOpenChange={(abierta) => !abierta && cerrar()}>
            <DialogContent
                showCloseButton={false}
                className="top-0 left-0 flex h-dvh w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 rounded-none p-0 sm:max-w-none"
            >
                <div className="flex shrink-0 items-center gap-2 border-b px-2 pt-[env(safe-area-inset-top)]">
                    {onVolver ? (
                        <button
                            type="button"
                            aria-label="Volver"
                            className="flex size-12 items-center justify-center"
                            onClick={() => {
                                if (estado.porPerderse() && !window.confirm(DESCARTAR)) return;
                                estado.limpiar();
                                onVolver();
                            }}
                        >
                            <ArrowLeft className="size-5" />
                        </button>
                    ) : (
                        <span className="w-2" />
                    )}
                    <DialogTitle className="min-w-0 flex-1 truncate py-4 text-base">{titulo}</DialogTitle>
                    <button type="button" aria-label="Cerrar" className="flex size-12 items-center justify-center" onClick={cerrar}>
                        <X className="size-5" />
                    </button>
                </div>
                {/* Controles altos para el dedo; 16px en los campos evita el zoom de iOS. */}
                <div
                    onInputCapture={(e) => {
                        if (!(e.target as HTMLElement).closest('[data-buscador]')) estado.ensuciar();
                    }}
                    onClickCapture={(e) => {
                        if ((e.target as HTMLElement).closest('form button')) estado.ensuciar();
                    }}
                    className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-4 pb-[calc(env(safe-area-inset-bottom)+5rem)] [&_[data-slot=input]]:h-11 [&_[data-slot=select-trigger]]:!h-11 [&_button[type=submit]]:h-12 [&_select]:h-11 [&_select]:text-base"
                >
                    {children(guardado)}
                </div>
            </DialogContent>
        </Dialog>
    );
}
