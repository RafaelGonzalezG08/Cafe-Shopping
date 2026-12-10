import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { crearAdmin, crearUsuario, formProducto, pedir } from './ayuda';

let admin: string;
let cajero: string;
let contab: string;

/** Inserta una venta con fecha fija (para probar agrupaciones sin depender de hoy). */
async function ventaEn(fechaIso: string, total: number, metodo = 'EFECTIVO') {
  const id = crypto.randomUUID();
  const ms = Date.parse(fechaIso);
  const u = await env.DB.prepare(`SELECT id FROM users WHERE email = 'duena@x.com'`).first<{ id: string }>();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO sales (id, fecha, subtotal, impuestos, total, metodo_pago, user_id, created_at) VALUES (?1, ?2, ?3, 0, ?3, ?4, ?5, ?2)`).bind(id, ms, total, metodo, u!.id),
    env.DB.prepare(`INSERT INTO invoices (id, sale_id, numero, estado, created_at, updated_at) VALUES (?1, ?2, ?3, 'PENDIENTE', ?4, ?4)`).bind(crypto.randomUUID(), id, `FAC-T-${id.slice(0, 6)}`, ms),
  ]);
  return id;
}

beforeAll(async () => {
  admin = await crearAdmin();
  cajero = await crearUsuario(admin, 'cajero@x.com', 'CAJERO');
  contab = await crearUsuario(admin, 'conta@x.com', 'CONTABILIDAD');
  // 1 de marzo de 2025, 9:30 PM en RD = 2 de marzo 01:30 UTC: debe contar como dia 1.
  await ventaEn('2025-03-02T01:30:00Z', 100);
  await ventaEn('2025-03-01T15:00:00Z', 50, 'CREDITO');
  await ventaEn('2025-03-10T15:00:00Z', 30);
  await ventaEn('2025-04-05T15:00:00Z', 20);
  await pedir('/expenses', { metodo: 'POST', token: admin, cuerpo: { categoria: 'Luz', descripcion: 'Edenorte', monto: 40, fecha: '2025-03-05T15:00:00Z' } });
  await pedir('/expenses', { metodo: 'POST', token: admin, cuerpo: { categoria: 'Luz', descripcion: 'Edenorte 2', monto: 10, fecha: '2025-03-06T15:00:00Z' } });
  await pedir('/expenses', { metodo: 'POST', token: admin, cuerpo: { categoria: 'Renta', descripcion: 'Local, marzo', monto: 25, fecha: '2025-03-07T15:00:00Z' } });
});

describe('reportes', () => {
  it('ventas por dia en hora de RD, y por semana, mes y año', async () => {
    const dia = await pedir('/reports/sales?from=2025-03-01&to=2025-03-31', { token: contab });
    expect(dia.body).toEqual([
      { periodo: '2025-03-01', ventas: 2, subtotal: 150, impuestos: 0, total: 150 },
      { periodo: '2025-03-10', ventas: 1, subtotal: 30, impuestos: 0, total: 30 },
    ]);
    const mes = await pedir('/reports/sales?to=2025-12-31&group=month', { token: contab });
    expect(mes.body.map((m: any) => [m.periodo, m.total])).toEqual([['2025-03', 180], ['2025-04', 20]]);
    const sem = await pedir('/reports/sales?from=2025-03-01&to=2025-03-31&group=week', { token: contab });
    expect(sem.body.map((s: any) => s.periodo)).toEqual(['2025-W09', '2025-W11']);
    expect((await pedir('/reports/sales?to=2025-12-31&group=year', { token: contab })).body).toEqual([
      { periodo: '2025', ventas: 4, subtotal: 200, impuestos: 0, total: 200 },
    ]);
    expect((await pedir('/reports/sales', { token: cajero })).status).toBe(403);
  });

  it('gastos por categoria y flujo de caja', async () => {
    const g = await pedir('/reports/expenses?from=2025-03-01&to=2025-03-31', { token: contab });
    expect(g.body).toEqual({ total: 75, categorias: [{ categoria: 'Luz', monto: 50 }, { categoria: 'Renta', monto: 25 }] });
    const f = await pedir('/reports/cashflow?from=2025-03-01&to=2025-03-31', { token: contab });
    // Vendido 180 (50 a credito sin cobrar), gastos 75.
    expect(f.body).toEqual({ ingresos: 180, egresos: 75, neto: 105, cobrado: 130, saldoEnCaja: 55, balanceTotal: 105 });
  });

  it('transacciones: mezcla, filtros, busqueda y CSV', async () => {
    const t = await pedir('/reports/transactions?from=2025-03-01&to=2025-03-31', { token: contab });
    expect(t.body.items.map((x: any) => x.tipo)).toEqual(['VENTA', 'GASTO', 'GASTO', 'GASTO', 'VENTA', 'VENTA']);
    expect(t.body.totales).toEqual({ ingresos: 180, egresos: 75, neto: 105 });
    expect(t.body.items[0]).toMatchObject({ descripcion: 'Venta de contado', usuario: 'Dueña', signo: 'INGRESO', fecha: '2025-03-10T15:00:00.000Z' });

    const soloCredito = await pedir('/reports/transactions?from=2025-03-01&to=2025-03-31&metodoPago=CREDITO', { token: contab });
    expect(soloCredito.body.items.map((x: any) => x.descripcion)).toEqual(['Venta a credito']);
    const buscar = await pedir('/reports/transactions?from=2025-03-01&to=2025-03-31&tipo=gasto&q=renta', { token: contab });
    expect(buscar.body.items.map((x: any) => x.referencia)).toEqual(['Renta']);

    const { SELF } = await import('cloudflare:test');
    const csv = await SELF.fetch('https://api.test/api/reports/transactions/export?from=2025-03-07&to=2025-03-07', {
      headers: { Authorization: `Bearer ${contab}` },
    });
    expect(csv.headers.get('content-type')).toContain('text/csv');
    expect(await csv.text()).toBe('fecha,tipo,descripcion,referencia,cliente,usuario,metodoPago,signo,monto\n2025-03-07T15:00:00.000Z,GASTO,"Local, marzo",Renta,,Dueña,,EGRESO,25');
  });

  it('margenes por producto con el costo de la venta (solo ADMIN)', async () => {
    const p = await pedir('/products', { metodo: 'POST', token: admin, form: formProducto({ nombre: 'Anillo', precioUnitario: '100', costoUnitario: '40', stock: '9' }) });
    await pedir('/sales', { metodo: 'POST', token: cajero, cuerpo: { metodoPago: 'EFECTIVO', tasaImpuesto: 0, items: [{ productId: p.body.id, descripcion: 'Anillo', cantidad: 2, precioUnitario: 100 }, { descripcion: 'Grabado', cantidad: 1, precioUnitario: 50 }] } });
    // Cambiar el costo despues no mueve el margen historico.
    await pedir(`/products/${p.body.id}`, { metodo: 'PUT', token: admin, form: formProducto({ costoUnitario: '90' }) });
    const r = await pedir('/reports/costs?from=2026-01-01', { token: admin });
    expect(r.body.productos).toEqual([
      { productId: p.body.id, nombre: 'Anillo', sku: p.body.sku, unidades: 2, ingresos: 200, costo: 80, utilidad: 120, margenPct: 60 },
      { productId: null, nombre: 'Grabado', sku: null, unidades: 1, ingresos: 50, costo: 0, utilidad: 50, margenPct: 100 },
    ]);
    expect(r.body.totales).toEqual({ ingresos: 250, costo: 80, utilidad: 170, margenPct: 68 });
    expect((await pedir('/reports/costs', { token: contab })).status).toBe(403);
  });

  it('dashboard (tambien para cajero) y deudas', async () => {
    const d = await pedir('/reports/dashboard', { token: cajero });
    expect(d.status).toBe(200);
    expect(d.body.ventasHoy).toEqual({ total: 250, cantidad: 1 });
    expect(d.body.deudaTotalPendiente).toBe(0);
    expect(d.body.gastosRecientes).toHaveLength(3);
    expect(d.body.balanceTotalMes).toBe(250);
    expect((await pedir('/reports/clients/debts', { token: contab })).body).toEqual([]);
  });
});
