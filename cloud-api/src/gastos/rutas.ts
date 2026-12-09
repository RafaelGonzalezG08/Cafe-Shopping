import { Hono } from 'hono';
import type { AppEnv } from '../tipos';
import { Rol } from '../enums';
import { errorDatos, noEncontrado } from '../errores';
import { ahora, auditar, fila, nuevoId } from '../db';
import { requiereRol, requiereSesion } from '../auth/middleware';
import { verificarClave } from '../comun/clave';
import { desdeMs, hastaMs } from '../comun/fechas';

// Puerto de backend/src/expenses.
export const rutasGastos = new Hono<AppEnv>();
rutasGastos.use('*', requiereSesion);
const conPermiso = requiereRol(Rol.ADMIN, Rol.CONTABILIDAD);
const FECHAS = { fechas: ['fecha', 'createdAt'] };

/**
 * El rango es de dias completos en hora de RD, igual que en Ventas. (El
 * backend de escritorio tomaba "hasta" como medianoche UTC y dejaba fuera los
 * gastos del ultimo dia; aqui se corrige.)
 */
rutasGastos.get('/', async (c) => {
  const from = c.req.query('from');
  const to = c.req.query('to');
  const cond: string[] = [];
  const val: number[] = [];
  if (from) {
    val.push(desdeMs(from));
    cond.push(`e.fecha >= ?${val.length}`);
  }
  if (to) {
    val.push(hastaMs(to));
    cond.push(`e.fecha <= ?${val.length}`);
  }
  const { results } = await c.env.DB.prepare(
    `SELECT e.*, u.nombre AS u_nombre FROM expenses e JOIN users u ON u.id = e.user_id
     ${cond.length ? `WHERE ${cond.join(' AND ')}` : ''} ORDER BY e.fecha DESC`,
  )
    .bind(...val)
    .all<Record<string, unknown>>();
  return c.json(results.map(({ u_nombre, ...e }) => ({ ...fila(e, FECHAS)!, user: { nombre: u_nombre } })));
});

rutasGastos.post('/', conPermiso, async (c) => {
  const b = ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  const errores = Object.keys(b)
    .filter((k) => !['fecha', 'categoria', 'descripcion', 'monto'].includes(k))
    .map((k) => `property ${k} should not exist`);
  if (b.fecha != null && (typeof b.fecha !== 'string' || Number.isNaN(Date.parse(b.fecha)))) {
    errores.push('fecha must be a valid ISO 8601 date string');
  }
  if (typeof b.categoria !== 'string' || b.categoria.length < 2) errores.push('categoria must be longer than or equal to 2 characters');
  if (typeof b.descripcion !== 'string' || b.descripcion.length < 2) errores.push('descripcion must be longer than or equal to 2 characters');
  if (typeof b.monto !== 'number' || !(b.monto > 0)) errores.push('El monto debe ser mayor a cero.');
  if (errores.length) throw errorDatos(errores);

  const id = nuevoId();
  const t = ahora();
  const userId = c.get('usuario').userId;
  await c.env.DB.prepare(
    `INSERT INTO expenses (id, fecha, categoria, descripcion, monto, user_id, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
  )
    .bind(id, b.fecha ? new Date(b.fecha as string).getTime() : t, b.categoria, b.descripcion, b.monto, userId, t)
    .run();
  await auditar(c.env.DB, 'Expense', id, 'CREATE', userId, b);
  return c.json(fila(await c.env.DB.prepare(`SELECT * FROM expenses WHERE id = ?1`).bind(id).first(), FECHAS), 201);
});

rutasGastos.delete('/:id', conPermiso, async (c) => {
  const id = c.req.param('id');
  const b = ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  const sobran = Object.keys(b).filter((k) => k !== 'password');
  if (sobran.length) throw errorDatos(sobran.map((k) => `property ${k} should not exist`));
  const userId = c.get('usuario').userId;
  await verificarClave(c.env.DB, userId, b.password);
  const r = await c.env.DB.prepare(`DELETE FROM expenses WHERE id = ?1`).bind(id).run();
  if (r.meta.changes === 0) throw noEncontrado('Gasto no encontrado.');
  await auditar(c.env.DB, 'Expense', id, 'DELETE', userId);
  return c.json({ id, deleted: true });
});

