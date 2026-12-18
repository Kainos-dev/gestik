// src/components/layout/sidebar.tsx
'use client';

import type { ReactNode } from 'react';
import Link, { useLinkStatus } from 'next/link';
import { createPortal } from 'react-dom';
import { usePathname } from 'next/navigation';
import { Bell, LayoutDashboard, Users, CreditCard, Receipt, TrendingUp, Smartphone } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useMobileNav } from './mobile-nav-context';

const NAV_ITEMS = [
    { href: '/dashboard', label: 'Balance Mensual', icon: LayoutDashboard },
    { href: '/clientes-y-servicios', label: 'Servicios y Clientes', icon: Users },
    { href: '/pagos', label: 'Ingresos', icon: CreditCard },
    { href: '/gastos', label: 'Gastos', icon: Receipt },
    { href: '/gestion', label: 'Gestión General', icon: TrendingUp },
    { href: '/avisos', label: 'Avisos', icon: Bell },
];

// Sólo en celulares, y primero.
const PANEL_MOVIL = { href: '/panel', label: 'Panel Móvil', icon: Smartphone };

// Barra fina arriba de todo desde que se toca una sección hasta que llega su
// contenido. Reemplaza a un loading.tsx a propósito: React demora unos 300 ms en
// cambiar un esqueleto por el contenido, aunque el servidor ya haya respondido.
// Va en un portal porque en mobile el menú se cierra (y se corre) al tocarlo.
function BarraDeCarga() {
    const { pending } = useLinkStatus();
    if (!pending) return null;
    return createPortal(
        <div
            role="status"
            aria-label="Cargando"
            data-cargando="true"
            className="pointer-events-none fixed inset-x-0 top-0 z-[60] h-1 animate-pulse bg-primary"
        />,
        document.body
    );
}

export function Sidebar({ contadorAvisos, celular }: { contadorAvisos: ReactNode; celular: boolean }) {
    const pathname = usePathname();
    const { open, close } = useMobileNav();

    return (
        <>
            {/* Fondo oscuro atrás del menú, sólo en mobile mientras está abierto —
                tocarlo cierra el menú, igual que tocar afuera de cualquier drawer. */}
            {open && (
                <div className="fixed inset-0 z-40 bg-black/50 md:hidden" onClick={close} aria-hidden="true" />
            )}
            <aside
                className={cn(
                    // En mobile: panel fijo que entra/sale deslizando desde la
                    // izquierda (drawer). Desde "md" para arriba: vuelve a ser
                    // parte del flujo normal, siempre visible, como antes.
                    'fixed inset-y-0 left-0 z-50 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] w-60 shrink-0 border-r bg-background flex flex-col transition-transform duration-200 md:static md:translate-x-0',
                    open ? 'translate-x-0' : '-translate-x-full'
                )}
            >
                <div className="h-16 flex items-center px-5 border-b">
                    <span className="font-semibold text-lg">Kainos Gestik</span>
                </div>

                <nav className="flex-1 p-3 space-y-1">
                    {(celular ? [PANEL_MOVIL, ...NAV_ITEMS] : NAV_ITEMS).map(({ href, label, icon: Icon }) => {
                        const active = pathname === href || pathname.startsWith(href + '/');
                        return (
                            <Link
                                key={href}
                                href={href}
                                onClick={close}
                                data-activo={active}
                                className={cn(
                                    'group flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors',
                                    active
                                        ? 'bg-primary text-primary-foreground'
                                        : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                                )}
                            >
                                <Icon className="h-4 w-4" />
                                {label}
                                {href === '/avisos' && contadorAvisos}
                                <BarraDeCarga />
                            </Link>
                        );
                    })}
                </nav>
            </aside>
        </>
    );
}
