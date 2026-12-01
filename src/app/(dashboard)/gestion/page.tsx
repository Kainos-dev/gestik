// src/app/(dashboard)/gestion/page.tsx
// Vista analítica del negocio: qué entró, qué se gastó, qué quedó y qué viene.
// Los saldos de las cuentas y el reparto están en Balance Mensual.
import { getDatosGestion } from '@/features/finanzas/gestion';
import { GestionDashboard } from '@/features/finanzas/components/gestion-dashboard';

export default async function GestionPage() {
    return <GestionDashboard datos={await getDatosGestion()} />;
}
