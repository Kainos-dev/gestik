/**
 * En un celular, abrir Gestik en Balance Mensual (un marcador viejo, un enlace
 * de afuera) lleva al Panel Móvil. Va en el <head>, así que sólo corre cuando el
 * navegador carga la página desde cero: elegirla en el menú no lo dispara, y se
 * exceptúan recargar, Atrás/Adelante y las cargas que salen de la propia app.
 * "replace" no deja /dashboard en el historial: no hay bucle al volver atrás.
 */
export const INGRESO_CELULAR = `(function () {
    try {
        if (location.pathname !== '/dashboard') return;
        var carga = performance.getEntriesByType('navigation')[0];
        if (carga && carga.type !== 'navigate') return;
        if (document.referrer && new URL(document.referrer).origin === location.origin) return;
        location.replace('/panel');
    } catch (e) {}
})();`;
