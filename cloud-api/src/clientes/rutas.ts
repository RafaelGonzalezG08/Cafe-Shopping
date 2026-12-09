import { Hono } from 'hono';
import type { AppEnv } from '../tipos';
import { ESTADOS_DEUDA_CON_SALDO, Rol } from '../enums';
import { errorDatos, noEncontrado } from '../errores';
import { ahora, auditar, fila, filas, nuevoId } from '../db';
import { email, opcional, texto, validar } from '../validar';
import { requiereRol, requiereSesion } from '../auth/middleware';
import { enTandas, marcadores } from '../comun/lotes';

// Puerto de backend/src/clients. La exportacion a Excel va en el dispositivo.
export const rutasClientes = new Hono<AppEnv>();
rutasClientes.use('*', requiereSesion);

const FECHAS_CLIENTE = { fechas: ['createdAt', 'updatedAt', 'lastReminderSentAt'] };
const CON_SALDO = ESTADOS_DEUDA_CON_SALDO.map((e) => `'${e}'`).join(', ');

/** Un campo vacio del formulario ("") cuenta como no enviado, igual que el @Transform del DTO. */
function sinVacios(cuerpo: unknown): Record<string, unknown> {
  if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) return cuerpo as Record<string, unknown>;
  const out: Record<string, unknown> = { ...(cuerpo as Record<string, unknown>) };
  for (const k of ['email', 'direccion', 'notas']) {
    if (typeof out[k] === 'string' && (out[k] as string).trim() === '') delete out[k];
  }
  return out;
}

interface DatosCliente {
  nombre?: string;
  telefono?: string;
  email?: string;
  direccion?: string;
  notas?: string;
}

function leerCliente(cuerpo: unknown, parcial: boolean): DatosCliente {
  const req = <R extends (v: unknown) => string | null>(r: R) => (parcial ? opcional(r) : r);
  return validar<Record<string, unknown>>(sinVacios(cuerpo), {
    nombre: req(texto(2, 'El nombre debe tener al menos 2 caracteres.')),
    telefono: req(texto(7, 'Ingresa un telefono valido (incluye codigo de pais).')),
    email: opcional(email('El correo no es valido.')),
    direccion: opcional(texto()),
    notas: opcional(texto()),
  }) as DatosCliente;
}

async function obtenerCliente(db: D1Database, id: string) {
  const c = await db.prepare(`SELECT * FROM clients WHERE id = ?1`).bind(id).first();
  if (!c) throw noEncontrado('Cliente no encontrado.');
  return fila(c, FECHAS_CLIENTE)!;
}

/** Ventas y deudas del cliente: con historial no se borra (perderia el rastro de sus facturas). */
async function historialPorCliente(db: D1Database, ids: string[]) {
  const ventas = new Map<string, number>();
  const deudas = new Map<string, number>();
  for (const tanda of enTandas(ids)) {
    const m = marcadores(tanda.length);
    const [v, d] = await db.batch<{ client_id: string; n: number }>([
      db.prepare(`SELECT client_id, COUNT(*) AS n FROM sales WHERE client_id IN (${m}) GROUP BY client_id`).bind(...tanda),
      db.prepare(`SELECT client_id, COUNT(*) AS n FROM client_debts WHERE client_id IN (${m}) GROUP BY client_id`).bind(...tanda),
    ]);
    for (const r of v.results) ventas.set(r.client_id, r.n);
    for (const r of d.results) deudas.set(r.client_id, r.n);
  }
  return { ventas: (id: string) => ventas.get(id) ?? 0, deudas: (id: string) => deudas.get(id) ?? 0 };
}

/**
 * Lista con la deuda pendiente sumada en SQL (no se traen las deudas fila
 * por fila: con ~2400 clientes eso pesaba mucho y la lista no las usa, el
 * detalle las pide aparte).
 *
 * Busqueda por palabras sueltas en cualquier orden: cada palabra tiene que
 * aparecer en el nombre, el telefono o el correo.
 */
rutasClientes.get('/', async (c) => {
  // 30 palabras como techo: cada una es un parametro y D1 admite 100.
  const palabras = (c.req.query('search') ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 30);
  const donde = palabras.map(
    (_, i) => `(c.nombre LIKE ?${i + 1} ESCAPE '\\' OR c.telefono LIKE ?${i + 1} ESCAPE '\\' OR c.email LIKE ?${i + 1} ESCAPE '\\')`,
  );
  const { results } = await c.env.DB.prepare(
    `SELECT c.*, COALESCE(d.saldo, 0) AS deuda_pendiente
     FROM clients c
     LEFT JOIN (
       SELECT client_id, SUM(amount_total - amount_paid) AS saldo
       FROM client_debts WHERE status IN (${CON_SALDO}) GROUP BY client_id
     ) d ON d.client_id = c.id
     ${donde.length ? `WHERE ${donde.join(' AND ')}` : ''}
     ORDER BY c.nombre ASC`,
  )
    .bind(...palabras.map((p) => `%${p.replace(/[\\%_]/g, (x) => `\\${x}`)}%`))
    .all();
  return c.json(filas(results, FECHAS_CLIENTE));
});

/** Detalle: deudas (con el id de su venta) y las ultimas 20 ventas con su factura. */
rutasClientes.get('/:id', async (c) => {
  const id = c.req.param('id');
  const cliente = await obtenerCliente(c.env.DB, id);
  const [deudas, ventas] = await c.env.DB.batch([
    c.env.DB.prepare(`SELECT * FROM client_debts WHERE client_id = ?1 ORDER BY created_at DESC`).bind(id),
    c.env.DB.prepare(`SELECT * FROM sales WHERE client_id = ?1 ORDER BY created_at DESC LIMIT 20`).bind(id),
  ]);
  const idsVentas = (ventas.results as { id: string }[]).map((v) => v.id);
  const facturas = new Map<string, unknown>();
  if (idsVentas.length) {
    const { results } = await c.env.DB.prepare(`SELECT * FROM invoices WHERE sale_id IN (${marcadores(idsVentas.length)})`)
      .bind(...idsVentas)
      .all();
    for (const f of filas<{ saleId: string }>(results, { fechas: ['createdAt', 'updatedAt', 'sentWhatsappAt', 'whatsappProximoIntento'] })) {
      facturas.set(f.saleId, f);
    }
  }
  return c.json({
    ...cliente,
    debts: filas<{ saleId: string | null }>(deudas.results as Record<string, unknown>[], {
      fechas: ['dueDate', 'createdAt', 'updatedAt'],
    }).map((d) => ({ ...d, sale: d.saleId ? { id: d.saleId } : null })),
    sales: filas<{ id: string }>(ventas.results as Record<string, unknown>[], { fechas: ['fecha', 'createdAt'] }).map((v) => ({
      ...v,
      invoice: facturas.get(v.id) ?? null,
    })),
  });
});

rutasClientes.post('/', async (c) => {
  const dto = leerCliente(await c.req.json().catch(() => null), false);
  const id = nuevoId();
  const t = ahora();
  await c.env.DB.prepare(
    `INSERT INTO clients (id, nombre, telefono, email, direccion, notas, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)`,
  )
    .bind(id, dto.nombre, dto.telefono, dto.email ?? null, dto.direccion ?? null, dto.notas ?? null, t)
    .run();
  await auditar(c.env.DB, 'Client', id, 'CREATE', c.get('usuario').userId, dto);
  return c.json(await obtenerCliente(c.env.DB, id), 201);
});

rutasClientes.put('/:id', async (c) => {
  const id = c.req.param('id');
  const dto = leerCliente(await c.req.json().catch(() => null), true);
  await obtenerCliente(c.env.DB, id);
  const campos = (['nombre', 'telefono', 'email', 'direccion', 'notas'] as const).filter((k) => dto[k] !== undefined);
  const sets = [...campos.map((k, i) => `${k} = ?${i + 1}`), `updated_at = ?${campos.length + 1}`];
  await c.env.DB.prepare(`UPDATE clients SET ${sets.join(', ')} WHERE id = ?${campos.length + 2}`)
    .bind(...campos.map((k) => dto[k]), ahora(), id)
    .run();
  await auditar(c.env.DB, 'Client', id, 'UPDATE', c.get('usuario').userId, dto);
  return c.json(await obtenerCliente(c.env.DB, id));
});

rutasClientes.delete('/:id', requiereRol(Rol.ADMIN), async (c) => {
  const id = c.req.param('id');
  await obtenerCliente(c.env.DB, id);
  const h = await historialPorCliente(c.env.DB, [id]);
  const ventas = h.ventas(id);
  const deudas = h.deudas(id);
  if (ventas > 0 || deudas > 0) {
    throw errorDatos(
      `No se puede borrar este cliente porque ya tiene historial (${ventas} venta(s) y ${deudas} deuda(s)). ` +
        `Borrarlo eliminaria el rastro de facturas ya emitidas a su nombre.`,
    );
  }
  await c.env.DB.prepare(`DELETE FROM clients WHERE id = ?1`).bind(id).run();
  await auditar(c.env.DB, 'Client', id, 'DELETE', c.get('usuario').userId);
  return c.json({ id, deleted: true });
});

/** Borrado en lote con la MISMA regla: los que tienen historial se listan aparte con el motivo. */
rutasClientes.post('/bulk/eliminar', requiereRol(Rol.ADMIN), async (c) => {
  const { ids } = ((await c.req.json().catch(() => ({}))) ?? {}) as { ids?: unknown };
  if (!Array.isArray(ids) || ids.length < 1) throw errorDatos('Selecciona al menos un cliente.');
  if (ids.some((x) => typeof x !== 'string')) throw errorDatos('each value in ids must be a string');

  const existentes: { id: string; nombre: string }[] = [];
  for (const tanda of enTandas(ids as string[])) {
    const { results } = await c.env.DB.prepare(`SELECT id, nombre FROM clients WHERE id IN (${marcadores(tanda.length)})`)
      .bind(...tanda)
      .all<{ id: string; nombre: string }>();
    existentes.push(...results);
  }
  const h = await historialPorCliente(c.env.DB, existentes.map((x) => x.id));
  const omitidos: { id: string; nombre: string; motivo: string }[] = [];
  const aBorrar: string[] = [];
  for (const cl of existentes) {
    const v = h.ventas(cl.id);
    const d = h.deudas(cl.id);
    if (v > 0 || d > 0) omitidos.push({ id: cl.id, nombre: cl.nombre, motivo: `tiene ${v} venta(s) y ${d} deuda(s)` });
    else aBorrar.push(cl.id);
  }
  for (const tanda of enTandas(aBorrar)) {
    await c.env.DB.prepare(`DELETE FROM clients WHERE id IN (${marcadores(tanda.length)})`).bind(...tanda).run();
  }
  if (aBorrar.length > 0) {
    await auditar(c.env.DB, 'Client', 'eliminar-lote', 'DELETE', c.get('usuario').userId, {
      eliminados: aBorrar.length,
      omitidos: omitidos.length,
    });
  }
  return c.json({ eliminados: aBorrar.length, omitidos }, 201);
});
