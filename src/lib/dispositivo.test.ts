import { describe, expect, it } from 'vitest';
import { esCelular } from './dispositivo';

const con = (cabeceras: Record<string, string>) => esCelular(new Headers(cabeceras));

describe('esCelular', () => {
    it('reconoce celulares y descarta computadoras y tablets', () => {
        expect(con({ 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148' })).toBe(true);
        expect(con({ 'user-agent': 'Mozilla/5.0 (Linux; Android 14; K) Chrome/130 Mobile Safari/537.36' })).toBe(true);
        expect(con({ 'user-agent': 'Mozilla/5.0 (Linux; Android 14; SM-X700) Chrome/130 Safari/537.36' })).toBe(false);
        expect(con({ 'user-agent': 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) Mobile/15E148' })).toBe(false);
        expect(con({ 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130 Safari/537.36' })).toBe(false);
        expect(con({ 'sec-ch-ua-mobile': '?0', 'user-agent': 'iPhone' })).toBe(false);
        expect(con({ 'sec-ch-ua-mobile': '?1' })).toBe(true);
        expect(con({})).toBe(false);
    });
});
