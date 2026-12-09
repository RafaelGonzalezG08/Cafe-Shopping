import { Hono } from 'hono';
import type { AppEnv } from '../tipos';
import { Rol } from '../enums';
import { conflicto, errorDatos, noEncontrado } from '../errores';
import { ahora, auditar, filas, nuevoId } from '../db';
import { requiereRol, requiereSesion } from '../auth/middleware';
import { clasificarExistentesEn } from '../productos/servicio';

// Puerto de backend/src/categories.
export const rutasCategorias = new Hono<AppEnv>();
rutasCategorias.use('*', requiereSesion);

rutasCategorias.get('/', async (c) => {
  const { results } = await c.env.DB.prepare(`SELECT * FROM categories ORDER BY nombre ASC`).all();
  return c.json(filas(results, { fechas: ['createdAt'] }));
});

rutasCategorias.post('/', async (c) => {
  const { nombre } = ((await c.req.json().catch(() => ({}))) ?? {}) as { nombre?: unknown };
  const limpio = typeof nombre === 'string' ? nombre.trim() : '';
  if (!limpio) throw errorDatos('El nombre de la categoria no puede estar vacio.');

  // Comparacion sin importar mayusculas: el indice unico de SQLite si las
  // distingue y dejaria crear "Anillo" y "ANILLO" como dos categorias.
  const { results } = await c.env.DB.prepare(`SELECT nombre FROM categories`).all<{ nombre: string }>();
  if (results.some((x) => x.nombre.toLowerCase() === limpio.toLowerCase())) {
    throw conflicto('Ya existe una categoria con ese nombre.');
  }

  const id = nuevoId();
  const creadaEn = ahora();
  await c.env.DB.prepare(`INSERT INTO categories (id, nombre, created_at) VALUES (?1, ?2, ?3)`).bind(id, limpio, creadaEn).run();
  // Las piezas que ya existian y empiezan con ese nombre entran solas.
  const clasificadas = await clasificarExistentesEn(c.env.DB, id, limpio);
  await auditar(c.env.DB, 'Category', id, 'CREATE', c.get('usuario').userId, { nombre: limpio, clasificadas });
  return c.json({ id, nombre: limpio, createdAt: new Date(creadaEn).toISOString(), clasificadas }, 201);
});

/** Borra la categoria; sus productos quedan sin categoria (la FK es SET NULL). */
rutasCategorias.delete('/:id', requiereRol(Rol.ADMIN), async (c) => {
  const id = c.req.param('id');
  const cat = await c.env.DB.prepare(`SELECT nombre FROM categories WHERE id = ?1`).bind(id).first<{ nombre: string }>();
  if (!cat) throw noEncontrado('Categoria no encontrada.');
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE products SET categoria_id = NULL WHERE categoria_id = ?1`).bind(id),
    c.env.DB.prepare(`DELETE FROM categories WHERE id = ?1`).bind(id),
  ]);
  await auditar(c.env.DB, 'Category', id, 'DELETE', c.get('usuario').userId, { nombre: cat.nombre });
  return c.json({ id, deleted: true });
});
