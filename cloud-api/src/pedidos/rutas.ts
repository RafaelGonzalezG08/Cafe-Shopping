import { Hono } from 'hono';
import type { AppEnv } from '../tipos';
import { EstadoPedido, Rol } from '../enums';
import { conflicto, errorDatos, noEncontrado } from '../errores';
import { ahora, auditar, fila, nuevoId } from '../db';
import { requiereRol, requiereSesion } from '../auth/middleware';
import { enTandas, marcadores } from '../comun/lotes';
import { desdeMs, diaRd } from '../comun/fechas';

// Puerto de backend/src/orders. Un pedido solo existe mientras la pieza no
// llega al cliente: marcarlo ENTREGADO lo borra (la factura queda como registro).
export const rutasPedidos = new Hono<AppEnv>();
rutasPedidos.use('*', requiereSesion);

const ESTADOS = Object.values(EstadoPedido) as string[];
type Urgencia = 'ATRASADO' | 'HOY' | 'PROXIMO' | 'SIN_FECHA';

/** Por dia de calendario en hora de RD (no del navegador, que puede estar en otra zona). */
function urgencia(fechaEntregaMs: number | null): Urgencia {
  if (fechaEntregaMs == null) return 'SIN_FECHA';
  const entrega = diaRd(fechaEntregaMs);
  const hoy = diaRd(Date.now());
  return entrega < hoy ? 'ATRASADO' : entrega === hoy ? 'HOY' : 'PROXIMO';
}

/** Resumen de la venta de cada pedido: cliente, lineas y factura. */
async function previasDeVentas(db: D1Database, ids: string[]) {
  const mapa = new Map<string, Record<string, unknown>>();
  for (const tanda of enTandas(ids)) {
    const m = marcadores(tanda.length);
    const [ventas, items] = await db.batch<Record<string, unknown>>([
      db
        .prepare(
          `SELECT s.id, s.fecha, s.total, s.metodo_pago, s.client_id, c.nombre AS c_nombre, c.telefono AS c_telefono,
                  i.numero AS i_numero, i.png_url AS i_png_url, i.estado AS i_estado
           FROM sales s LEFT JOIN clients c ON c.id = s.client_id LEFT JOIN invoices i ON i.sale_id = s.id
           WHERE s.id IN (${m})`,
        )
        .bind(...tanda),
      db.prepare(`SELECT id, sale_id, descripcion, cantidad FROM sale_items WHERE sale_id IN (${m}) ORDER BY rowid`).bind(...tanda),
    ]);
    for (const v of ventas.results) {
      mapa.set(v.id as string, {
        id: v.id,
        fecha: new Date(v.fecha as number).toISOString(),
        total: v.total,
        metodoPago: v.metodo_pago,
        client: v.client_id ? { id: v.client_id, nombre: v.c_nombre, telefono: v.c_telefono } : null,
        items: [],
        invoice: v.i_numero ? { numero: v.i_numero, pngUrl: v.i_png_url, estado: v.i_estado } : null,
      });
    }
    for (const it of items.results) {
      (mapa.get(it.sale_id as string)?.items as unknown[] | undefined)?.push({ id: it.id, descripcion: it.descripcion, cantidad: it.cantidad });
    }
  }
  return mapa;
}

/** Pedidos con su venta y urgencia; los de fecha mas proxima primero, los sin fecha al final. */
async function listar(db: D1Database, where = '', params: unknown[] = []) {
  const { results } = await db
    .prepare(`SELECT * FROM orders ${where} ORDER BY fecha_entrega IS NULL, fecha_entrega ASC, created_at ASC`)
    .bind(...params)
    .all<Record<string, unknown>>();
  const ventas = await previasDeVentas(db, results.map((o) => o.sale_id as string));
  return results.map((o) => ({
    ...fila<Record<string, unknown>>(o, { fechas: ['fechaEntrega', 'createdAt', 'updatedAt'] })!,
    sale: ventas.get(o.sale_id as string) ?? null,
    urgencia: urgencia(o.fecha_entrega as number | null),
  }));
}

async function uno(db: D1Database, id: string) {
  const [o] = await listar(db, 'WHERE id = ?1', [id]);
  if (!o) throw noEncontrado('Pedido no encontrado.');
  return o;
}

const fechaValida = (v: unknown) => typeof v === 'string' && !Number.isNaN(Date.parse(v));

rutasPedidos.get('/', async (c) => {
  const estado = c.req.query('estado');
  if (estado && !ESTADOS.includes(estado)) throw errorDatos('Estado de pedido invalido.');
  return c.json(await listar(c.env.DB, estado ? 'WHERE estado = ?1' : '', estado ? [estado] : []));
});

rutasPedidos.get('/summary', async (c) => {
  const pedidos = (await listar(c.env.DB)) as (Awaited<ReturnType<typeof listar>>[number] & { estado: string })[];
  return c.json({
    total: pedidos.length,
    pendientes: pedidos.filter((o) => o.estado === EstadoPedido.PENDIENTE).length,
    empacados: pedidos.filter((o) => o.estado === EstadoPedido.EMPACADO).length,
    atrasados: pedidos.filter((o) => o.urgencia === 'ATRASADO').length,
    paraHoy: pedidos.filter((o) => o.urgencia === 'HOY').length,
    proximos: pedidos.slice(0, 5),
  });
});

rutasPedidos.get('/:id', async (c) => c.json(await uno(c.env.DB, c.req.param('id'))));

rutasPedidos.post('/', async (c) => {
  const b = ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  const errores = Object.keys(b).filter((k) => !['saleId', 'fechaEntrega', 'notas'].includes(k)).map((k) => `property ${k} should not exist`);
  if (typeof b.saleId !== 'string' || b.saleId.length < 1) errores.push('Debes indicar la venta del pedido.');
  if (b.fechaEntrega != null && !fechaValida(b.fechaEntrega)) errores.push('La fecha de entrega no es valida.');
  if (b.notas != null && typeof b.notas !== 'string') errores.push('notas must be a string');
  if (errores.length) throw errorDatos(errores);

  const db = c.env.DB;
  if (!(await db.prepare(`SELECT 1 FROM sales WHERE id = ?1`).bind(b.saleId).first())) throw noEncontrado('La venta indicada no existe.');
  if (await db.prepare(`SELECT 1 FROM orders WHERE sale_id = ?1`).bind(b.saleId).first()) {
    throw conflicto('Esa venta ya tiene un pedido registrado.');
  }
  const id = nuevoId();
  const t = ahora();
  await db
    .prepare(`INSERT INTO orders (id, sale_id, estado, fecha_entrega, notas, created_at, updated_at) VALUES (?1, ?2, 'PENDIENTE', ?3, ?4, ?5, ?5)`)
    .bind(id, b.saleId, b.fechaEntrega ? desdeMs(b.fechaEntrega as string) : null, (b.notas as string | undefined)?.trim() || null, t)
    .run();
  await auditar(db, 'Order', id, 'CREATE', c.get('usuario').userId, { saleId: b.saleId, fechaEntrega: b.fechaEntrega });
  return c.json(await uno(db, id), 201);
});

rutasPedidos.patch('/:id', async (c) => {
  const id = c.req.param('id');
  const b = ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  const errores = Object.keys(b).filter((k) => !['estado', 'fechaEntrega', 'notas'].includes(k)).map((k) => `property ${k} should not exist`);
  if (b.estado != null && !ESTADOS.includes(b.estado as string)) errores.push('Estado de pedido invalido.');
  // "" quita la fecha (asi lo manda el frontend).
  if (b.fechaEntrega != null && b.fechaEntrega !== '' && !fechaValida(b.fechaEntrega)) errores.push('La fecha de entrega no es valida.');
  if (b.notas != null && typeof b.notas !== 'string') errores.push('notas must be a string');
  if (errores.length) throw errorDatos(errores);

  const db = c.env.DB;
  const pedido = await db.prepare(`SELECT sale_id FROM orders WHERE id = ?1`).bind(id).first<{ sale_id: string }>();
  if (!pedido) throw noEncontrado('Pedido no encontrado.');
  const userId = c.get('usuario').userId;

  if (b.estado === EstadoPedido.ENTREGADO) {
    await db.prepare(`DELETE FROM orders WHERE id = ?1`).bind(id).run();
    await auditar(db, 'Order', id, 'DELETE', userId, { motivo: 'entregado al cliente', saleId: pedido.sale_id });
    return c.json({ id, entregado: true, saleId: pedido.sale_id });
  }

  const cambios: Record<string, unknown> = {};
  if (b.estado != null) cambios.estado = b.estado;
  if (b.notas != null) cambios.notas = (b.notas as string).trim() || null;
  if (b.fechaEntrega != null) cambios.fecha_entrega = b.fechaEntrega ? desdeMs(b.fechaEntrega as string) : null;
  const cols = Object.keys(cambios);
  if (cols.length === 0) throw errorDatos('No hay nada que actualizar en el pedido.');
  await db
    .prepare(`UPDATE orders SET ${cols.map((k, i) => `${k} = ?${i + 1}`).join(', ')}, updated_at = ?${cols.length + 1} WHERE id = ?${cols.length + 2}`)
    .bind(...Object.values(cambios), ahora(), id)
    .run();
  await auditar(db, 'Order', id, 'UPDATE', userId, cambios);
  return c.json(await uno(db, id));
});

rutasPedidos.delete('/:id', requiereRol(Rol.ADMIN), async (c) => {
  const id = c.req.param('id');
  const pedido = await c.env.DB.prepare(`SELECT sale_id FROM orders WHERE id = ?1`).bind(id).first<{ sale_id: string }>();
  if (!pedido) throw noEncontrado('Pedido no encontrado.');
  await c.env.DB.prepare(`DELETE FROM orders WHERE id = ?1`).bind(id).run();
  await auditar(c.env.DB, 'Order', id, 'DELETE', c.get('usuario').userId, { motivo: 'cancelado', saleId: pedido.sale_id });
  return c.json({ id, deleted: true });
});

