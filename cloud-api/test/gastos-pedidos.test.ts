import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { crearAdmin, crearUsuario, pedir } from './ayuda';
import { diaRd } from '../src/comun/fechas';

let admin: string;
let cajero: string;
let contab: string;
beforeAll(async () => {
  admin = await crearAdmin();
  cajero = await crearUsuario(admin, 'cajero@x.com', 'CAJERO');
  contab = await crearUsuario(admin, 'conta@x.com', 'CONTABILIDAD');
});

describe('gastos', () => {
  it('crear: rol y validacion', async () => {
    const no = await pedir('/expenses', { metodo: 'POST', token: cajero, cuerpo: { categoria: 'Luz', descripcion: 'Factura', monto: 10 } });
    expect(no.status).toBe(403);
    const mal = await pedir('/expenses', { metodo: 'POST', token: contab, cuerpo: { categoria: 'L', descripcion: 'Fa', monto: 0 } });
    expect(mal.body.message).toEqual(['categoria must be longer than or equal to 2 characters', 'El monto debe ser mayor a cero.']);
    const ok = await pedir('/expenses', { metodo: 'POST', token: contab, cuerpo: { categoria: 'Luz', descripcion: 'Edenorte', monto: 2500 } });
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ categoria: 'Luz', monto: 2500 });
  });

  it('el filtro "hasta" incluye el dia completo en hora de RD', async () => {
    // 9 de marzo de 2025 a las 10:00 PM en RD = 10 de marzo 02:00 UTC.
    await pedir('/expenses', { metodo: 'POST', token: admin, cuerpo: { categoria: 'Renta', descripcion: 'Local', monto: 100, fecha: '2025-03-10T02:00:00Z' } });
    const r = await pedir('/expenses?from=2025-03-09&to=2025-03-09', { token: cajero });
    expect(r.body.map((g: any) => g.categoria)).toEqual(['Renta']);
    expect(r.body[0].user).toEqual({ nombre: 'Dueña' });
    expect((await pedir('/expenses?to=2025-03-08', { token: cajero })).body).toEqual([]);
  });

  it('borrar pide la clave', async () => {
    const g = (await pedir('/expenses', { token: admin })).body[0];
    expect((await pedir(`/expenses/${g.id}`, { metodo: 'DELETE', token: contab, cuerpo: { password: 'x' } })).body.message).toBe('Clave incorrecta.');
    expect((await pedir(`/expenses/${g.id}`, { metodo: 'DELETE', token: contab, cuerpo: {} })).body.message).toBe('Debes ingresar tu clave.');
    expect((await pedir(`/expenses/${g.id}`, { metodo: 'DELETE', token: contab, cuerpo: { password: 'clave123' } })).body).toEqual({ id: g.id, deleted: true });
    expect((await pedir(`/expenses/${g.id}`, { metodo: 'DELETE', token: contab, cuerpo: { password: 'clave123' } })).status).toBe(404);
  });
});

describe('pedidos', () => {
  const venta = async () =>
    (
      await pedir('/sales', {
        metodo: 'POST',
        token: cajero,
        cuerpo: { metodoPago: 'EFECTIVO', tasaImpuesto: 0, items: [{ descripcion: 'Cadena', cantidad: 2, precioUnitario: 300 }] },
      })
    ).body;
  const hoy = diaRd(Date.now());

  it('crear, urgencia, resumen y orden', async () => {
    const v1 = await venta();
    const v2 = await venta();
    const v3 = await venta();
    const a = await pedir('/orders', { metodo: 'POST', token: cajero, cuerpo: { saleId: v1.id, fechaEntrega: '2020-05-01', notas: '  envolver  ' } });
    expect(a.status).toBe(201);
    expect(a.body).toMatchObject({ estado: 'PENDIENTE', notas: 'envolver', urgencia: 'ATRASADO' });
    expect(a.body.sale).toMatchObject({ id: v1.id, total: 600, client: null, items: [{ descripcion: 'Cadena', cantidad: 2 }] });
    expect(a.body.sale.invoice.numero).toMatch(/^FAC-/);
    expect(diaRd(Date.parse(a.body.fechaEntrega))).toBe('2020-05-01');

    await pedir('/orders', { metodo: 'POST', token: cajero, cuerpo: { saleId: v2.id } });
    await pedir('/orders', { metodo: 'POST', token: cajero, cuerpo: { saleId: v3.id, fechaEntrega: hoy } });
    const rep = await pedir('/orders', { metodo: 'POST', token: cajero, cuerpo: { saleId: v1.id } });
    expect(rep.status).toBe(409);
    expect((await pedir('/orders', { metodo: 'POST', token: cajero, cuerpo: { saleId: 'nada' } })).status).toBe(404);

    const lista = await pedir('/orders', { token: cajero });
    expect(lista.body.map((o: any) => o.urgencia)).toEqual(['ATRASADO', 'HOY', 'SIN_FECHA']);
    const res = await pedir('/orders/summary', { token: cajero });
    expect(res.body).toMatchObject({ total: 3, pendientes: 3, empacados: 0, atrasados: 1, paraHoy: 1 });
  });

  it('cambiar estado y fecha; entregado lo borra; cancelar solo ADMIN', async () => {
    const [a, b] = (await pedir('/orders', { token: cajero })).body;
    const e = await pedir(`/orders/${a.id}`, { metodo: 'PATCH', token: cajero, cuerpo: { estado: 'EMPACADO', fechaEntrega: '' } });
    expect(e.body).toMatchObject({ estado: 'EMPACADO', fechaEntrega: null, urgencia: 'SIN_FECHA' });
    expect((await pedir(`/orders/${a.id}`, { metodo: 'PATCH', token: cajero, cuerpo: {} })).body.message).toBe('No hay nada que actualizar en el pedido.');
    expect((await pedir(`/orders/${a.id}`, { metodo: 'PATCH', token: cajero, cuerpo: { estado: 'PERDIDO' } })).body.message).toEqual(['Estado de pedido invalido.']);

    const ent = await pedir(`/orders/${a.id}`, { metodo: 'PATCH', token: cajero, cuerpo: { estado: 'ENTREGADO' } });
    expect(ent.body).toEqual({ id: a.id, entregado: true, saleId: a.saleId });
    expect((await pedir(`/orders/${a.id}`, { token: cajero })).status).toBe(404);
    // La venta sigue.
    expect((await pedir(`/sales/${a.saleId}`, { token: cajero })).status).toBe(200);

    expect((await pedir(`/orders/${b.id}`, { metodo: 'DELETE', token: cajero })).status).toBe(403);
    expect((await pedir(`/orders/${b.id}`, { metodo: 'DELETE', token: admin })).body).toEqual({ id: b.id, deleted: true });
    expect((await env.DB.prepare(`SELECT COUNT(*) AS n FROM orders`).first<any>()).n).toBe(1);
  });
});
