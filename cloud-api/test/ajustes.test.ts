import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { crearAdmin, crearUsuario, formProducto, pedir } from './ayuda';

let admin: string;
let cajero: string;
beforeAll(async () => {
  admin = await crearAdmin();
  cajero = await crearUsuario(admin, 'cajero@x.com', 'CAJERO');
});

const base = { nombre: 'Joyeria Rosa', tasaImpuesto: 0.18 };

describe('ajustes', () => {
  it('guarda el perfil y esconde los secretos al cajero', async () => {
    const r = await pedir('/settings/business-profile', {
      metodo: 'PUT',
      token: admin,
      cuerpo: { ...base, telefonoWhatsapp: '18095550000', cloudflareApiToken: 'secreto', relevoPedidosUrl: '' },
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ nombre: 'Joyeria Rosa', tasaImpuesto: 0.18, telefonoWhatsapp: '18095550000', cloudflareApiToken: 'secreto' });

    const deCajero = await pedir('/settings/business-profile', { token: cajero });
    expect(deCajero.body.nombre).toBe('Joyeria Rosa');
    expect(deCajero.body).not.toHaveProperty('cloudflareApiToken');
    expect(deCajero.body).not.toHaveProperty('relevoPedidosClave');
    expect((await pedir('/settings/business-profile', { metodo: 'PUT', token: cajero, cuerpo: base })).status).toBe(403);
  });

  it('valida nombre, tasa y la URL del relevo', async () => {
    const r = await pedir('/settings/business-profile', {
      metodo: 'PUT',
      token: admin,
      cuerpo: { nombre: 'J', tasaImpuesto: 1.5, relevoPedidosUrl: 'mi-relevo.workers.dev' },
    });
    expect(r.body.message).toEqual([
      'nombre must be longer than or equal to 2 characters',
      'tasaImpuesto must not be less than 0 and not greater than 1',
      'La URL del relevo no es valida. Tiene que empezar con https:// y ser la direccion completa de tu Worker de Cloudflare.',
    ]);
  });

  it('la tasa nueva se usa en las ventas', async () => {
    await pedir('/settings/business-profile', { metodo: 'PUT', token: admin, cuerpo: { ...base, tasaImpuesto: 0 } });
    const v = await pedir('/sales', { metodo: 'POST', token: cajero, cuerpo: { metodoPago: 'EFECTIVO', items: [{ descripcion: 'x', cantidad: 1, precioUnitario: 100 }] } });
    expect(v.body.total).toBe(100);
  });

  it('logo: sube a R2 y borra el anterior', async () => {
    const subir = (n: number) =>
      pedir('/settings/business-profile/logo', { metodo: 'POST', token: admin, form: formProducto({ file: new File([new Uint8Array(n)], 'l.webp', { type: 'image/webp' }) }) });
    const a = await subir(10);
    expect(a.status).toBe(201);
    expect(a.body.logoUrl).toMatch(/^\/uploads\/branding\/logo-\d+\.webp$/);
    const b = await subir(20);
    expect(await env.ARCHIVOS.head(a.body.logoUrl.slice(9))).toBeNull();
    expect((await env.ARCHIVOS.head(b.body.logoUrl.slice(9)))?.size).toBe(20);
  });

  it('red local e integraciones', async () => {
    expect((await pedir('/settings/red-local', { token: admin })).body).toEqual({ url: null, certUrl: null });
    expect((await pedir('/settings/integrations-status', { token: admin })).body).toEqual({ whatsapp: true });
  });
});
