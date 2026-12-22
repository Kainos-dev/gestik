import { Suspense } from 'react';
import { headers } from 'next/headers';
import { esCelular } from '@/lib/dispositivo';
import { ContadorInicial } from '@/features/avisos/components/contador-inicial';
import { Sidebar } from '@/components/layout/sidebar';
import { Topbar } from '@/components/layout/topbar';
import { MobileNavProvider } from '@/components/layout/mobile-nav-context';

export const dynamic = 'force-dynamic';

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
    const celular = esCelular(await headers());
    return (
        <MobileNavProvider>
            {/* dvh: en celulares, lo que dejan libre las barras del navegador. */}
            <div className="flex h-dvh overflow-hidden pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]">
                <Sidebar
                    celular={celular}
                    contadorAvisos={
                        <Suspense fallback={null}>
                            <ContadorInicial />
                        </Suspense>
                    }
                />
                <div className="flex flex-1 flex-col overflow-hidden">
                    <Topbar />
                    <main className="flex-1 overflow-y-auto bg-muted/30 p-4 sm:p-6 lg:py-4">{children}</main>
                </div>
            </div>
        </MobileNavProvider>
    );
}
