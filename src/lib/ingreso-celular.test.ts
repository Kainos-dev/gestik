import { describe, expect, it, vi } from 'vitest';
import { INGRESO_CELULAR } from './ingreso-celular';

function abrir(pathname: string, type = 'navigate', referrer = '') {
    const replace = vi.fn();
    new Function('location', 'performance', 'document', INGRESO_CELULAR)(
        { pathname, origin: 'https://gestik.test', replace },
        { getEntriesByType: () => [{ type }] },
        { referrer }
    );
    return replace.mock.calls[0]?.[0] ?? null;
}

describe('ingreso desde el celular', () => {
    it('abrir Balance Mensual desde un marcador o un enlace externo lleva al panel', () => {
        expect(abrir('/dashboard')).toBe('/panel');
        expect(abrir('/dashboard', 'navigate', 'https://web.whatsapp.com/')).toBe('/panel');
    });

    it('recargar, volver atrás o llegar desde la app deja Balance Mensual', () => {
        expect(abrir('/dashboard', 'reload')).toBeNull();
        expect(abrir('/dashboard', 'back_forward')).toBeNull();
        expect(abrir('/dashboard', 'navigate', 'https://gestik.test/pagos')).toBeNull();
    });

    it('no toca las otras secciones', () => {
        for (const ruta of ['/panel', '/pagos', '/gastos', '/login']) expect(abrir(ruta)).toBeNull();
    });
});
