import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { crearAdmin, crearUsuario, formProducto, pedir } from './ayuda';
import { anioRd, diaRd } from '../src/comun/fechas';

let admin: string;
let cajero: string;
let cliente: string;
const PREFIJO = `FAC-${anioRd()}-`;

async function producto(nombre: string, stock: number, precio = 100, costo = 40): Promise<string> {
  const r = await pedir('/products', {
    metodo: 'POST',
    token: admin,
    form: formProducto({ nombre, precioUnitario: String(precio), costoUnitario: String(costo), stock: String(stock) }),
  });
  return r.body.id;
}
const stockDe = async (id: string) => (await env.DB.prepare(`SELECT stock FROM products WHERE id = ?1`).bind(id).first<{ stock: number }>())!.stock;
const vender = (cuerpo: Record<string, unknown>, token = cajero) => pedir('/sales', { metodo: 'POST', token, cuerpo });
const linea = (productId: string, cantidad = 1, precioUnitario = 100) => ({ productId, descripcion: 'Pieza', cantidad, precioUnitario });

beforeAll(async () => {
  admin = await crearAdmin();
  cajero = await crearUsuario(admin, 'cajero@x.com', 'CAJERO');
  cliente = (await pedir('/clients', { metodo: 'POST', token: cajero, cuerpo: { nombre: 'Clienta Fiel', telefono: '8095550000' } })).body.id;
});

describe('crear venta', () => {
  it('descuenta stock, copia el costo, calcula totales y numera la factura', async () => {
    const p = await producto('Anillo', 5);
    const r = await vender({ metodoPago: 'EFECTIVO', descuentoPct: 10, items: [linea(p, 2), { descripcion: 'Grabado', cantidad: 1, precioUnitario: 50 }] });
    expect(r.status).toBe(201);
    // bruto 250, -10% = 225, impuesto 18% del perfil = 40.5
    expect(r.body).toMatchObject({ subtotal: 225, impuestos: 40.5, total: 265.5, descuentoPct: 10, metodoPago: 'EFECTIVO' });
    expect(r.body.invoice).toMatchObject({ numero: `${PREFIJO}00001`, estado: 'PENDIENTE', pngUrl: null });
    expect(r.body.items.map((i: any) => [i.descripcion, i.costoUnitario, i.total])).toEqual([
      ['Pieza', 40, 200],
      ['Grabado', 0, 50],
    ]);
    expect(r.body.user.nombre).toBe('cajero@x.com');
    expect(r.body.fecha).toMatch(/Z$/);
    expect(await stockDe(p)).toBe(3);
  });

  it('a credito exige cliente y crea la deuda; pedido crea la orden', async () => {
    const p = await producto('Collar', 2);
    const sin = await vender({ metodoPago: 'CREDITO', items: [linea(p)] });
    expect(sin.status).toBe(400);
    expect(sin.body.message).toBe('Una venta a credito requiere seleccionar un cliente.');

    const r = await vender({ metodoPago: 'CREDITO', clientId: cliente, tasaImpuesto: 0, esPedido: true, fechaEntrega: '2026-12-24', items: [linea(p)] });
    expect(r.status).toBe(201);
    const deuda = await env.DB.prepare(`SELECT * FROM client_debts WHERE sale_id = ?1`).bind(r.body.id).first<any>();
    expect(deuda).toMatchObject({ client_id: cliente, amount_total: 100, amount_paid: 0, status: 'PENDIENTE' });
    const orden = await env.DB.prepare(`SELECT * FROM orders WHERE sale_id = ?1`).bind(r.body.id).first<any>();
    expect(diaRd(orden.fecha_entrega)).toBe('2026-12-24');
  });

  it('mensajes claros: stock insuficiente, producto borrado, validacion', async () => {
    const p = await producto('Pulsera', 1);
    const r = await vender({ metodoPago: 'EFECTIVO', items: [linea(p, 2)] });
    expect(r.status).toBe(400);
    expect(r.body.message).toBe('No hay stock suficiente de "Pulsera": quedan 1 y se intentaron vender 2.');

    const borrado = await vender({ metodoPago: 'EFECTIVO', items: [{ ...linea('no-existe'), descripcion: 'Dije viejo' }] });
    expect(borrado.body.message).toContain('Ya no estan en el inventario: "Dije viejo"');

    const mal = await vender({ metodoPago: 'BITCOIN', items: [{ descripcion: 'x', cantidad: 0, precioUnitario: 0 }] });
    expect(mal.status).toBe(400);
    expect(mal.body.message).toEqual(['Metodo de pago invalido.', 'La cantidad debe ser al menos 1.', 'El precio unitario debe ser mayor a cero.']);
    expect((await vender({ metodoPago: 'EFECTIVO', items: [] })).body.message).toEqual(['La venta debe tener al menos un item.']);
    expect(await stockDe(p)).toBe(1);
  });

  it('ventas simultaneas: nunca stock negativo ni numeros repetidos', async () => {
    const p = await producto('Ultimas piezas', 3);
    const antes = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM invoices`).first<{ n: number }>())!.n;
    const resultados = await Promise.all(Array.from({ length: 12 }, () => vender({ metodoPago: 'EFECTIVO', items: [linea(p)] })));
    const ok = resultados.filter((r) => r.status === 201);
    expect(ok).toHaveLength(3);
    expect(resultados.filter((r) => r.status === 400)).toHaveLength(9);
    expect(await stockDe(p)).toBe(0);
    const numeros = ok.map((r) => r.body.invoice.numero);
    expect(new Set(numeros).size).toBe(3);
    const total = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM invoices`).first<{ n: number }>())!.n;
    expect(total).toBe(antes + 3);
  });

  it('el siguiente numero sale del mayor como numero, aunque haya rellenos distintos', async () => {
    // Un numero viejo sin relleno de ceros (como los de datos importados).
    await env.DB.prepare(`UPDATE invoices SET numero = ?1 WHERE numero = ?2`).bind(`${PREFIJO}40`, `${PREFIJO}00001`).run();
    const p = await producto('Numeracion', 1);
    const r = await vender({ metodoPago: 'EFECTIVO', items: [linea(p)] });
    expect(r.body.invoice.numero).toBe(`${PREFIJO}00041`);
  });
});

describe('listar', () => {
  it('filtra por dia en hora de RD y por cliente', async () => {
    const hoy = diaRd(Date.now());
    const todas = await pedir(`/sales?from=${hoy}&to=${hoy}`, { token: cajero });
    expect(todas.status).toBe(200);
    expect(todas.body.length).toBeGreaterThan(3);
    expect(todas.body[0].invoice.numero).toMatch(/^FAC-/);
    expect(todas.body[0].items.length).toBeGreaterThan(0);

    expect((await pedir('/sales?to=2020-01-01', { token: cajero })).body).toEqual([]);
    const delCliente = await pedir(`/sales?clientId=${cliente}`, { token: cajero });
    expect(delCliente.body).toHaveLength(1);
    expect(delCliente.body[0].client).toEqual({ id: cliente, nombre: 'Clienta Fiel', telefono: '8095550000' });
  });
});

describe('corregir y eliminar', () => {
  it('corregir: clave, devuelve y descuenta stock, sigue la deuda y desactualiza la imagen', async () => {
    const a = await producto('Corr A', 5);
    const b = await producto('Corr B', 5);
    const v = (await vender({ metodoPago: 'CREDITO', clientId: cliente, tasaImpuesto: 0, items: [linea(a, 2)] })).body;
    await env.DB.prepare(`UPDATE invoices SET png_url = '/uploads/invoices/x.png', estado = 'GENERADA' WHERE sale_id = ?1`).bind(v.id).run();

    const cajeroNo = await pedir(`/sales/${v.id}`, { metodo: 'PUT', token: cajero, cuerpo: { adminPassword: 'clave123', items: [linea(b)] } });
    expect(cajeroNo.status).toBe(403);
    const malaClave = await pedir(`/sales/${v.id}`, { metodo: 'PUT', token: admin, cuerpo: { adminPassword: 'otra', items: [linea(b)] } });
    expect(malaClave.status).toBe(403);
    expect(malaClave.body.message).toBe('Clave de administrador incorrecta.');
    const quitar = await pedir(`/sales/${v.id}`, { metodo: 'PUT', token: admin, cuerpo: { adminPassword: 'clave123', clientId: null, items: [linea(b)] } });
    expect(quitar.body.message).toContain('Una venta a credito tiene que quedar a nombre de un cliente');

    const r = await pedir(`/sales/${v.id}`, { metodo: 'PUT', token: admin, cuerpo: { adminPassword: 'clave123', items: [linea(b, 3, 50)] } });
    expect(r.status).toBe(200);
    expect(r.body.total).toBe(150);
    expect(r.body.invoice).toMatchObject({ pngUrl: null, estado: 'PENDIENTE' });
    expect(await stockDe(a)).toBe(5);
    expect(await stockDe(b)).toBe(2);
    const deuda = await env.DB.prepare(`SELECT amount_total FROM client_debts WHERE sale_id = ?1`).bind(v.id).first<any>();
    expect(deuda.amount_total).toBe(150);

    // Sin stock para la correccion: no cambia nada.
    const sinStock = await pedir(`/sales/${v.id}`, { metodo: 'PUT', token: admin, cuerpo: { adminPassword: 'clave123', items: [linea(b, 9)] } });
    expect(sinStock.body.message).toBe('No hay stock suficiente de "Corr B": quedan 5 y se intentaron vender 9.');
    expect(await stockDe(b)).toBe(2);
  });

  it('no baja el total por debajo de lo abonado ni elimina con abonos', async () => {
    const p = await producto('Abonada', 5);
    const v = (await vender({ metodoPago: 'CREDITO', clientId: cliente, tasaImpuesto: 0, items: [linea(p, 2)] })).body;
    await env.DB.prepare(`UPDATE client_debts SET amount_paid = 150, status = 'PARCIAL' WHERE sale_id = ?1`).bind(v.id).run();

    const bajar = await pedir(`/sales/${v.id}`, { metodo: 'PUT', token: admin, cuerpo: { adminPassword: 'clave123', items: [linea(p, 1)] } });
    expect(bajar.body.message).toContain('No se puede bajar el total a RD$ 100.00: el cliente ya abono RD$ 150.00');
    const borrar = await pedir(`/sales/${v.id}`, { metodo: 'DELETE', token: admin, cuerpo: { adminPassword: 'clave123' } });
    expect(borrar.status).toBe(400);
    expect(borrar.body.message).toContain('el cliente ya abono RD$ 150.00');
  });

  it('eliminar devuelve las piezas y borra factura, deuda e imagen', async () => {
    const p = await producto('Para borrar', 4);
    const v = (await vender({ metodoPago: 'CREDITO', clientId: cliente, esPedido: true, items: [linea(p, 3)] })).body;
    await env.ARCHIVOS.put('invoices/borrar.png', new Uint8Array([1]));
    await env.DB.prepare(`UPDATE invoices SET png_url = '/uploads/invoices/borrar.png?v=1' WHERE sale_id = ?1`).bind(v.id).run();

    const r = await pedir(`/sales/${v.id}`, { metodo: 'DELETE', token: admin, cuerpo: { adminPassword: 'clave123' } });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ id: v.id, deleted: true, numeroFactura: v.invoice.numero });
    expect(await stockDe(p)).toBe(4);
    for (const t of ['sales', 'invoices', 'client_debts', 'orders', 'sale_items']) {
      const col = t === 'sales' ? 'id' : 'sale_id';
      expect((await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE ${col} = ?1`).bind(v.id).first<any>()).n).toBe(0);
    }
    expect(await env.ARCHIVOS.head('invoices/borrar.png')).toBeNull();
    expect((await pedir(`/sales/${v.id}`, { token: admin })).status).toBe(404);
  });
});
