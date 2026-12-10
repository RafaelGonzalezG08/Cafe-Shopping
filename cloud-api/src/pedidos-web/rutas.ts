import { Hono } from 'hono';
import type { AppEnv } from '../tipos';
import { errorDatos, conflicto } from '../errores';
import { ahora, auditar } from '../db';
import { requiereSesion } from '../auth/middleware';
import { verificarClave } from '../comun/clave';
import { enTandas, marcadores } from '../comun/lotes';
import { crearVenta, leerVenta } from '../ventas/servicio';
import type { ItemPedidoWeb } from './parser';
import { conItems, crearDesdeTexto, ESTADOS_PEDIDO_WEB, obtenerPedidoWeb } from './servicio';

// Puerto de backend/src/web-orders/web-orders.controller.ts.
export const rutasPedidosWeb = new Hono<AppEnv>();
rutasPedidosWeb.use('*', requiereSesion);
const cuerpo = async (c: { req: { json: () => Promise<unknown> } }) =>
  ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;

rutasPedidosWeb.get('/', async (c) => {
  const estado = c.req.query('estado');
  const { results } = await c.env.DB.prepare(`SELECT * FROM web_orders ${estado ? 'WHERE estado = ?1' : ''} ORDER BY created_at DESC`)
    .bind(...(estado ? [estado] : []))
    .all();
  return c.json(results.map((r) => conItems(r)));
});

rutasPedidosWeb.post('/', async (c) => {
  const b = await cuerpo(c);
  const sobran = Object.keys(b).filter((k) => k !== 'texto');
  if (sobran.length) throw errorDatos(sobran.map((k) => `property ${k} should not exist`));
  if (typeof b.texto !== 'string' || b.texto.length < 1) throw errorDatos(['Pega el mensaje del pedido.']);
  return c.json(await crearDesdeTexto(c.env.DB, b.texto, c.get('usuario').userId), 201);
});

rutasPedidosWeb.patch('/:id', async (c) => {
  const id = c.req.param('id');
  const b = await cuerpo(c);
  if (!ESTADOS_PEDIDO_WEB.includes(b.estado as (typeof ESTADOS_PEDIDO_WEB)[number]) || Object.keys(b).length !== 1) {
    throw errorDatos(['Estado invalido.']);
  }
  await obtenerPedidoWeb(c.env.DB, id);
  await c.env.DB.prepare(`UPDATE web_orders SET estado = ?1, updated_at = ?2 WHERE id = ?3`).bind(b.estado, ahora(), id).run();
  await auditar(c.env.DB, 'WebOrder', id, 'UPDATE', c.get('usuario').userId, { estado: b.estado });
  return c.json(await obtenerPedidoWeb(c.env.DB, id));
});

/**
 * Convierte el pedido en una venta real con los items TAL COMO el cliente los
 * pidio (precio que vio en la web). Si el SKU sigue existiendo la linea queda
 * enlazada al producto (descuenta stock); si no, va como articulo suelto.
 */
rutasPedidosWeb.post('/:id/atender', async (c) => {
  const id = c.req.param('id');
  const b = await cuerpo(c);
  const permitidos = ['clientId', 'metodoPago', 'fechaVencimiento', 'esPedido', 'fechaEntrega', 'descuentoPct'];
  const sobran = Object.keys(b).filter((k) => !permitidos.includes(k));
  if (sobran.length) throw errorDatos(sobran.map((k) => `property ${k} should not exist`));

  const db = c.env.DB;
  const pedido = await obtenerPedidoWeb(db, id);
  if (pedido.estado !== 'PENDIENTE') throw conflicto('Este pedido ya fue atendido o cancelado.');

  const items = pedido.items;
  const skus = [...new Set(items.map((i) => i.sku?.toUpperCase()).filter((s): s is string => Boolean(s)))];
  const porSku = new Map<string, { id: string; nombre: string }>();
  for (const tanda of enTandas(skus)) {
    const { results } = await db
      .prepare(`SELECT id, nombre, sku FROM products WHERE UPPER(sku) IN (${marcadores(tanda.length)})`)
      .bind(...tanda)
      .all<{ id: string; nombre: string; sku: string }>();
    for (const p of results) porSku.set(p.sku.toUpperCase(), p);
  }
  const lineas = items.map((it: ItemPedidoWeb) => {
    const p = it.sku ? porSku.get(it.sku.toUpperCase()) : undefined;
    return {
      ...(p ? { productId: p.id } : {}),
      descripcion: p?.nombre ?? it.nombre,
      cantidad: it.cantidad,
      precioUnitario: Math.round((it.total / it.cantidad) * 100) / 100,
    };
  });
  const venta = (await crearVenta(db, leerVenta({ ...b, items: lineas }), c.get('usuario').userId)) as Awaited<ReturnType<typeof crearVenta>> & { id: string };
  await db.prepare(`UPDATE web_orders SET estado = 'ATENDIDO', sale_id = ?1, updated_at = ?2 WHERE id = ?3`).bind(venta.id, ahora(), id).run();
  await auditar(db, 'WebOrder', id, 'UPDATE', c.get('usuario').userId, { accion: 'atendido', saleId: venta.id });
  return c.json(venta, 201);
});

rutasPedidosWeb.delete('/:id', async (c) => {
  const id = c.req.param('id');
  const b = await cuerpo(c);
  const userId = c.get('usuario').userId;
  await verificarClave(c.env.DB, userId, b.password);
  const pedido = await obtenerPedidoWeb(c.env.DB, id);
  await c.env.DB.prepare(`DELETE FROM web_orders WHERE id = ?1`).bind(id).run();
  await auditar(c.env.DB, 'WebOrder', id, 'DELETE', userId, { codigo: pedido.codigo });
  return c.json({ id, deleted: true });
});
