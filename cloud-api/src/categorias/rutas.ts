import { Hono } from 'hono';
import type { AppEnv } from '../tipos';
import { Rol } from '../enums';
import { conflicto, errorDatos, noEncontrado } from '../errores';
import { ahora, auditar, fila, filas, nuevoId } from '../db';
import { requiereRol, requiereSesion } from '../auth/middleware';
import { clasificarExistentesEn } from '../productos/servicio';
import { borrarArchivo, extensionDeImagen, MAX_IMAGEN_BYTES, subirArchivo } from '../comun/archivos';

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
  const cat = await c.env.DB.prepare(`SELECT nombre, portada_url FROM categories WHERE id = ?1`)
    .bind(id)
    .first<{ nombre: string; portada_url: string | null }>();
  if (!cat) throw noEncontrado('Categoria no encontrada.');
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE products SET categoria_id = NULL WHERE categoria_id = ?1`).bind(id),
    c.env.DB.prepare(`DELETE FROM categories WHERE id = ?1`).bind(id),
  ]);
  await borrarArchivo(c.env, cat.portada_url);
  await auditar(c.env.DB, 'Category', id, 'DELETE', c.get('usuario').userId, { nombre: cat.nombre });
  return c.json({ id, deleted: true });
});

/**
 * Foto de portada de la categoria (tarjetas "Compra por categoria" del
 * catalogo web). Llega ya reducida desde el dispositivo, como las fotos de
 * producto. Reemplazarla borra la anterior de R2.
 */
rutasCategorias.post('/:id/portada', requiereRol(Rol.ADMIN), async (c) => {
  const id = c.req.param('id');
  const cat = await c.env.DB.prepare(`SELECT portada_url FROM categories WHERE id = ?1`).bind(id).first<{ portada_url: string | null }>();
  if (!cat) throw noEncontrado('Categoria no encontrada.');
  const archivo = (await c.req.parseBody()).file;
  if (!(archivo instanceof File)) throw errorDatos('No se recibio ningun archivo.');
  if (!archivo.type.startsWith('image/')) throw errorDatos('El archivo debe ser una imagen.');
  if (archivo.size > MAX_IMAGEN_BYTES) throw errorDatos('La imagen es demasiado grande.');
  const url = await subirArchivo(c.env, `categorias/${id}-${Date.now()}.${extensionDeImagen(archivo.type)}`, await archivo.arrayBuffer(), archivo.type);
  await c.env.DB.prepare(`UPDATE categories SET portada_url = ?1 WHERE id = ?2`).bind(url, id).run();
  if (cat.portada_url && cat.portada_url !== url) await borrarArchivo(c.env, cat.portada_url);
  await auditar(c.env.DB, 'Category', id, 'UPDATE', c.get('usuario').userId, { portadaUrl: url });
  return c.json(fila(await c.env.DB.prepare(`SELECT * FROM categories WHERE id = ?1`).bind(id).first(), { fechas: ['createdAt'] }), 201);
});

/** Quita la portada: el catalogo vuelve a usar la foto de la primera pieza. */
rutasCategorias.delete('/:id/portada', requiereRol(Rol.ADMIN), async (c) => {
  const id = c.req.param('id');
  const cat = await c.env.DB.prepare(`SELECT portada_url FROM categories WHERE id = ?1`).bind(id).first<{ portada_url: string | null }>();
  if (!cat) throw noEncontrado('Categoria no encontrada.');
  await c.env.DB.prepare(`UPDATE categories SET portada_url = NULL WHERE id = ?1`).bind(id).run();
  await borrarArchivo(c.env, cat.portada_url);
  await auditar(c.env.DB, 'Category', id, 'UPDATE', c.get('usuario').userId, { portadaUrl: null });
  return c.json({ id, portadaUrl: null });
});
