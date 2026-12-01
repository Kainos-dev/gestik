import { NextRequest, NextResponse } from 'next/server';
import { getCantidadAvisos } from '@/features/avisos/cantidad';
import { SESSION_COOKIE, isValidSessionToken } from '@/lib/session';

export const dynamic = 'force-dynamic';

// Sólo la cantidad, para el menú. proxy.ts ya exige la sesión; se vuelve a
// comprobar acá para que no dependa únicamente del matcher.
export async function GET(request: NextRequest) {
    if (!(await isValidSessionToken(request.cookies.get(SESSION_COOKIE)?.value))) {
        return NextResponse.json({ error: 'No autorizado' }, { status: 401 });
    }
    return NextResponse.json(await getCantidadAvisos(), { headers: { 'Cache-Control': 'no-store' } });
}
