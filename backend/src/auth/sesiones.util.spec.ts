import { describirDispositivo, motivoVencimiento } from './sesiones.util';

describe('motivoVencimiento', () => {
  const ahora = new Date('2026-12-09T15:00:00Z');
  const hace = (min: number) => new Date(ahora.getTime() - min * 60_000);
  const sesion = (latido: number, interaccion: number) => ({
    ultimoLatido: hace(latido),
    ultimaInteraccion: hace(interaccion),
    cerradaEn: null,
  });

  it('viva: latido reciente y usada hace poco', () => {
    expect(motivoVencimiento(sesion(1, 10), ahora)).toBeNull();
  });
  it('30 min sin tocar la app, aunque siga abierta (latiendo)', () => {
    expect(motivoVencimiento(sesion(1, 29), ahora)).toBeNull();
    expect(motivoVencimiento(sesion(1, 30), ahora)).toBe('INACTIVIDAD');
  });
  it('5 min sin latido: app cerrada o celular apagado', () => {
    expect(motivoVencimiento(sesion(4, 4), ahora)).toBeNull();
    expect(motivoVencimiento(sesion(5, 5), ahora)).toBe('SIN_SEÑAL');
  });
  it('una sesion ya cerrada no "vence" otra vez', () => {
    expect(motivoVencimiento({ ...sesion(60, 60), cerradaEn: hace(50) }, ahora)).toBeNull();
  });
});

describe('describirDispositivo', () => {
  it.each([
    ['Mozilla/5.0 (Windows NT 10.0) AppleWebKit Electron/31.7.7 Chrome/126', 'Computadora (app de escritorio)'],
    ['Mozilla/5.0 (Linux; Android 14; RMX3710 Build/UP1A; wv) AppleWebKit Chrome/120 Mobile', 'Celular (app)'],
    ['Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit Chrome/120 Mobile', 'Celular Android (navegador)'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120', 'Computadora Windows (navegador)'],
    [undefined, 'Dispositivo desconocido'],
  ])('%s', (ua, esperado) => expect(describirDispositivo(ua)).toBe(esperado));
});
