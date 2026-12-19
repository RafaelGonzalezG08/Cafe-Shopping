import { env } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { crearAdmin, crearUsuario, formProducto, pedir } from './ayuda';
import { esRelevoPropio, revisarRelevo } from '../src/pedidos-web/relevo';

let admin: string;
let cajero: string;
let anillo: { id: string; sku: string };

const mensaje = (codigo: string, sku: string) => `Hola! Quiero hacer este pedido *#${codigo}*:

2 x Anillo oro (${sku}) - RD$ 3,000.00
1 x Pieza vieja (ZZ-9999) - RD$ 500.00

Total: RD$ 3,500.00`;

beforeAll(async () => {
  admin = await crearAdmin();
  cajero = await crearUsuario(admin, 'cajero@x.com', 'CAJERO');
  const p = await pedir('/products', { metodo: 'POST', token: admin, form: formProducto({ nombre: 'Anillo oro', precioUnitario: '1600', stock: '10' }) });
  anillo = p.body;
});
afterEach(() => vi.restoreAllMocks());

describe('pedidos web', () => {
  it('pegar el mensaje crea el pedido una sola vez', async () => {
    const r = await pedir('/web-orders', { metodo: 'POST', token: cajero, cuerpo: { texto: mensaje('PED-AAAA11', anillo.sku) } });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ codigo: 'PED-AAAA11', total: 3500, estado: 'PENDIENTE' });
    expect(r.body.items).toHaveLength(2);
    expect((await pedir('/web-orders', { metodo: 'POST', token: cajero, cuerpo: { texto: mensaje('PED-AAAA11', anillo.sku) } })).body.message).toBe(
      'El pedido PED-AAAA11 ya estaba registrado.',
    );
    expect((await pedir('/web-orders', { metodo: 'POST', token: cajero, cuerpo: { texto: 'hola' } })).body.message).toContain('No se reconoce ese texto');
  });

  it('atender: venta con el precio que vio el cliente; SKU que ya no existe va suelto', async () => {
    const [p] = (await pedir('/web-orders?estado=PENDIENTE', { token: cajero })).body;
    const v = await pedir(`/web-orders/${p.id}/atender`, { metodo: 'POST', token: cajero, cuerpo: { metodoPago: 'TRANSFERENCIA' } });
    expect(v.status).toBe(201);
    expect(v.body.items.map((i: any) => [i.productId, i.descripcion, i.precioUnitario])).toEqual([
      [anillo.id, 'Anillo oro', 1500],
      [null, 'Pieza vieja', 500],
    ]);
    const stock = await env.DB.prepare(`SELECT stock FROM products WHERE id = ?1`).bind(anillo.id).first<any>();
    expect(stock.stock).toBe(8);
    const tras = (await pedir('/web-orders', { token: cajero })).body[0];
    expect(tras).toMatchObject({ estado: 'ATENDIDO', saleId: v.body.id });
    expect((await pedir(`/web-orders/${p.id}/atender`, { metodo: 'POST', token: cajero, cuerpo: { metodoPago: 'EFECTIVO' } })).status).toBe(409);
  });

  it('cambiar estado y borrar con clave', async () => {
    const p = (await pedir('/web-orders', { metodo: 'POST', token: cajero, cuerpo: { texto: mensaje('PED-BBBB22', anillo.sku) } })).body;
    expect((await pedir(`/web-orders/${p.id}`, { metodo: 'PATCH', token: cajero, cuerpo: { estado: 'CANCELADO' } })).body.estado).toBe('CANCELADO');
    expect((await pedir(`/web-orders/${p.id}`, { metodo: 'PATCH', token: cajero, cuerpo: { estado: 'X' } })).body.message).toEqual(['Estado invalido.']);
    expect((await pedir(`/web-orders/${p.id}`, { metodo: 'DELETE', token: cajero, cuerpo: { password: 'mala' } })).status).toBe(403);
    expect((await pedir(`/web-orders/${p.id}`, { metodo: 'DELETE', token: cajero, cuerpo: { password: 'clave123' } })).body).toEqual({ id: p.id, deleted: true });
  });
});

describe('relevo (cron cada 3 minutos)', () => {
  /** Relevo falso: guarda lo que se borra. */
  function relevoFalso(pedidos: unknown[], ventas: unknown[]) {
    const borrados: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (entrada, init) => {
      const url = new URL(String(entrada));
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer clave-relevo');
      if (init?.method === 'DELETE') {
        borrados.push(decodeURIComponent(url.pathname));
        return new Response(null, { status: 204 });
      }
      return Response.json(url.pathname === '/pedidos' ? pedidos : ventas);
    });
    return borrados;
  }

  it('sin relevo configurado no hace nada', async () => {
    const espia = vi.spyOn(globalThis, 'fetch');
    expect(await revisarRelevo(env)).toEqual({ pedidos: 0, ventas: 0 });
    expect(espia).not.toHaveBeenCalled();
  });

  it('crea pedidos y ventas, y solo quita del relevo lo que ya no hace falta', async () => {
    await env.DB.prepare(`UPDATE business_profile SET relevo_pedidos_url = 'https://relevo.test/', relevo_pedidos_clave = 'clave-relevo'`).run();
    const borrados = relevoFalso(
      [
        { codigo: 'PED-CCCC33', texto: mensaje('PED-CCCC33', anillo.sku) },
        { codigo: 'PED-ROTO', texto: 'texto que no se entiende' },
      ],
      [
        { codigo: 'VNT-0001', venta: { metodoPago: 'credito', descuentoPct: 10, cliente: { nombre: 'Lucia', telefono: '+1 (809) 555-7777' }, items: [{ sku: anillo.sku.toLowerCase(), cantidad: 1, precio: 1600, talla: '7' }] } },
        { codigo: 'VNT-0002', venta: { metodoPago: 'CREDITO', items: [{ sku: anillo.sku, cantidad: 1, precio: 1600 }] } },
        { codigo: 'VNT-0003', venta: { metodoPago: 'EFECTIVO', items: [{ sku: anillo.sku, cantidad: 999, precio: 1600 }] } },
      ],
    );
    // Cliente ya existente con otro formato de telefono.
    await pedir('/clients', { metodo: 'POST', token: cajero, cuerpo: { nombre: 'Lucia Perez', telefono: '809-555-7777' } });

    expect(await revisarRelevo(env)).toEqual({ pedidos: 1, ventas: 1 });
    // El pedido que no se entiende se queda en el relevo para no perderlo.
    expect(borrados).toEqual(['/pedidos/PED-CCCC33', '/pos/ventas/VNT-0001', '/pos/ventas/VNT-0002', '/pos/ventas/VNT-0003']);

    const venta = await env.DB.prepare(`SELECT s.*, c.nombre FROM sales s JOIN clients c ON c.id = s.client_id WHERE web_codigo = 'VNT-0001'`).first<any>();
    expect(venta).toMatchObject({ nombre: 'Lucia Perez', metodo_pago: 'CREDITO', descuento_pct: 10 });
    const linea = await env.DB.prepare(`SELECT descripcion FROM sale_items WHERE sale_id = ?1`).bind(venta.id).first<any>();
    expect(linea.descripcion).toBe('Anillo oro (Size 7)');

    // Credito sin telefono y sin stock: caen como pedido pendiente con el motivo.
    const pendientes = (await pedir('/web-orders?estado=PENDIENTE', { token: cajero })).body.filter((p: any) => p.codigo.startsWith('VNT'));
    expect(pendientes.map((p: any) => p.codigo).sort()).toEqual(['VNT-0002', 'VNT-0003']);
    expect(pendientes.find((p: any) => p.codigo === 'VNT-0002').textoOriginal).toContain('necesita el telefono del cliente');
  });

  it('una venta repetida (ya creada) se quita sin duplicarla', async () => {
    const borrados = relevoFalso([], [{ codigo: 'VNT-0001', venta: { metodoPago: 'EFECTIVO', items: [{ sku: anillo.sku, cantidad: 1, precio: 10 }] } }]);
    expect(await revisarRelevo(env)).toEqual({ pedidos: 0, ventas: 0 });
    expect(borrados).toEqual(['/pos/ventas/VNT-0001']);
    expect((await env.DB.prepare(`SELECT COUNT(*) AS n FROM sales WHERE web_codigo = 'VNT-0001'`).first<any>()).n).toBe(1);
  });

  it('el relevo propio se llama por el Service Binding, no por fetch (Cloudflare da 404 entre Workers de la misma cuenta)', async () => {
    await env.DB.prepare(
      `UPDATE business_profile SET relevo_pedidos_url = 'https://cafe-shopping-pedidos.alguien.workers.dev', relevo_pedidos_clave = 'clave-relevo'`,
    ).run();
    const porFetch = vi.spyOn(globalThis, 'fetch');
    const rutas: string[] = [];
    const RELEVO = {
      fetch: async (entrada: RequestInfo | URL, init?: RequestInit) => {
        expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer clave-relevo');
        rutas.push(`${init?.method ?? 'GET'} ${new URL(String(entrada)).pathname}`);
        if (init?.method === 'DELETE') return new Response(null, { status: 204 });
        return Response.json(new URL(String(entrada)).pathname === '/pedidos' ? [{ codigo: 'PED-DDDD44', texto: mensaje('PED-DDDD44', anillo.sku) }] : []);
      },
    } as unknown as Fetcher;
    expect(await revisarRelevo({ ...env, RELEVO })).toEqual({ pedidos: 1, ventas: 0 });
    expect(rutas).toEqual(['GET /pedidos', 'DELETE /pedidos/PED-DDDD44', 'GET /pos/ventas']);
    expect(porFetch).not.toHaveBeenCalled();
    expect(esRelevoPropio('https://otro-relevo.alguien.workers.dev')).toBe(false);
  });

  it('si el relevo no responde, no rompe nada', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('sin internet'));
    expect(await revisarRelevo(env)).toEqual({ pedidos: 0, ventas: 0 });
  });
});
