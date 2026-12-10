import { conflicto, errorDatos, noEncontrado } from '../errores';
import { ahora, auditar, fila, nuevoId } from '../db';
import type { ItemPedidoWeb } from './parser';
import { parsearPedidoWeb } from './parser';

// Puerto de backend/src/web-orders/web-orders.service.ts.

export const ESTADOS_PEDIDO_WEB = ['PENDIENTE', 'ATENDIDO', 'CANCELADO'] as const;

export type PedidoWeb = Record<string, unknown> & { id: string; codigo: string; estado: string; items: ItemPedidoWeb[] };

export function conItems(row: Record<string, unknown> | null): PedidoWeb | null {
  const p = fila<Record<string, unknown>>(row, { fechas: ['createdAt', 'updatedAt'] });
  return p ? ({ ...p, items: JSON.parse(p.items as string) as ItemPedidoWeb[] } as PedidoWeb) : null;
}

async function insertar(db: D1Database, codigo: string, items: ItemPedidoWeb[], total: number, texto: string) {
  // El codigo es el unico hilo con el mensaje del cliente: el mismo pedido no se registra dos veces.
  if (await db.prepare(`SELECT 1 FROM web_orders WHERE codigo = ?1`).bind(codigo).first()) {
    throw conflicto(`El pedido ${codigo} ya estaba registrado.`);
  }
  const id = nuevoId();
  const t = ahora();
  await db
    .prepare(
      `INSERT INTO web_orders (id, codigo, items, total, estado, texto_original, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, 'PENDIENTE', ?5, ?6, ?6)`,
    )
    .bind(id, codigo, JSON.stringify(items), total, texto, t)
    .run();
  return conItems(await db.prepare(`SELECT * FROM web_orders WHERE id = ?1`).bind(id).first())!;
}

/** Interpreta el mensaje de WhatsApp pegado (o llegado por el relevo) y crea el pedido. */
export async function crearDesdeTexto(db: D1Database, texto: string, userId?: string) {
  const p = parsearPedidoWeb(texto);
  if (!p) {
    throw errorDatos(
      'No se reconoce ese texto como un pedido del catalogo. Pega el mensaje completo, ' +
        'tal como lo mando el cliente por WhatsApp (con el numero de pedido y el total).',
    );
  }
  const creado = await insertar(db, p.codigo, p.items, p.total, texto.trim());
  await auditar(db, 'WebOrder', creado.id, 'CREATE', userId, { codigo: p.codigo, total: p.total, items: p.items.length });
  return creado;
}

/** Venta web que no pudo crearse sola: queda como pedido pendiente para revisarla a mano. */
export async function crearDesdeItems(
  db: D1Database,
  params: { codigo: string; items: ItemPedidoWeb[]; total: number; nota: string },
  userId?: string,
) {
  const creado = await insertar(db, params.codigo, params.items, params.total, params.nota);
  await auditar(db, 'WebOrder', creado.id, 'CREATE', userId, { codigo: params.codigo, origen: 'venta-web-fallback' });
  return creado;
}

export async function obtenerPedidoWeb(db: D1Database, id: string) {
  const p = conItems(await db.prepare(`SELECT * FROM web_orders WHERE id = ?1`).bind(id).first());
  if (!p) throw noEncontrado('Pedido web no encontrado.');
  return p;
}
