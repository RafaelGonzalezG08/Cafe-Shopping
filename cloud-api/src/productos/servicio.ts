import type { Env } from '../tipos';
import { MATERIALES, type Material } from '../enums';
import { conflicto, errorDatos, noEncontrado } from '../errores';
import { ahora, auditar, fila, nuevoId } from '../db';
import { enTandas, marcadores } from '../comun/lotes';
import { normalizarTexto, primeraPalabraNormalizada } from '../comun/texto';
import { claveDeUrl, tamanosBajo, borrarArchivo } from '../comun/archivos';

// Puerto de backend/src/products/products.service.ts (mismas reglas).

export interface Producto {
  id: string;
  sku: string;
  nombre: string;
  precioUnitario: number;
  costoUnitario?: number;
  material: string;
  stock: number;
  imageUrl: string | null;
  tallas: string[];
  activo: boolean;
  categoriaId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DatosProducto {
  sku?: string;
  nombre?: string;
  precioUnitario?: number;
  costoUnitario?: number;
  stock?: number;
  material?: Material;
  tallas?: string[];
  activo?: boolean;
}

export interface GrupoDuplicado {
  nombre: string;
  precioUnitario: number;
  tamanoFotoBytes: number;
  mantiene: { id: string; sku: string };
  elimina: { id: string; sku: string }[];
}

function tallasDeTexto(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.map((x) => String(x)) : [];
  } catch {
    return [];
  }
}

/** Recorta, quita repetidas (sin importar mayusculas), respeta el orden y corta en 40. */
function normalizarTallas(tallas: string[]): string[] {
  const vistas = new Set<string>();
  const limpias: string[] = [];
  for (const t of tallas) {
    const v = String(t ?? '').trim();
    const clave = v.toLowerCase();
    if (v && !vistas.has(clave)) {
      vistas.add(clave);
      limpias.push(v);
    }
  }
  return limpias.slice(0, 40);
}

export function aProducto(row: Record<string, unknown> | null): Producto | null {
  const p = fila<Producto & { tallas: unknown }>(row, { fechas: ['createdAt', 'updatedAt'], booleanos: ['activo'] });
  return p ? { ...p, tallas: tallasDeTexto(p.tallas) } : null;
}

/** El costo es el margen del negocio: solo ADMIN lo recibe. */
export function sinCostoSiNoAdmin(p: Producto, esAdmin: boolean): Producto {
  if (esAdmin) return p;
  const { costoUnitario: _costo, ...resto } = p;
  return resto as Producto;
}

/**
 * Lee los campos del formulario de producto. Llega como multipart (lleva la
 * foto), donde TODO es texto: los numeros, "true"/"false" y las tallas (un
 * string JSON) se convierten aqui, con los mismos mensajes del DTO original.
 */
export function leerDatosProducto(form: Record<string, unknown>, { parcial }: { parcial: boolean }): DatosProducto {
  const errores: string[] = [];
  const datos: DatosProducto = {};
  const tiene = (k: string) => form[k] !== undefined && form[k] !== null && form[k] !== '';
  const num = (k: string) => Number(form[k]);

  if (tiene('sku')) datos.sku = String(form.sku);
  if (tiene('nombre') || !parcial) {
    const nombre = String(form.nombre ?? '');
    if (nombre.length < 2) errores.push('nombre must be longer than or equal to 2 characters');
    datos.nombre = nombre;
  }
  if (tiene('precioUnitario') || !parcial) {
    if (!(num('precioUnitario') > 0)) errores.push('El precio debe ser mayor a cero.');
    datos.precioUnitario = num('precioUnitario');
  }
  if (tiene('costoUnitario')) {
    if (!(num('costoUnitario') >= 0)) errores.push('costoUnitario must not be less than 0');
    datos.costoUnitario = num('costoUnitario');
  }
  if (tiene('stock') || !parcial) {
    if (!Number.isInteger(num('stock')) || num('stock') < 0) errores.push('stock must not be less than 0');
    datos.stock = num('stock');
  }
  if (tiene('material')) {
    if (!MATERIALES.includes(form.material as Material)) errores.push('Material invalido.');
    datos.material = form.material as Material;
  }
  if (form.tallas !== undefined && form.tallas !== null) {
    const crudo = form.tallas;
    let tallas: unknown = crudo;
    if (typeof crudo === 'string') {
      try {
        tallas = JSON.parse(crudo);
      } catch {
        tallas = [];
      }
    }
    const lista = Array.isArray(tallas) ? tallas : [];
    if (lista.length > 40) errores.push('Demasiados sizes (maximo 40).');
    if (lista.some((t) => typeof t !== 'string' || t.length < 1 || t.length > 20)) {
      errores.push('Cada size debe tener entre 1 y 20 caracteres.');
    }
    datos.tallas = lista as string[];
  }
  if (tiene('activo')) datos.activo = form.activo === true || form.activo === 'true';

  if (errores.length) throw errorDatos(errores);
  return datos;
}

/**
 * SKU tipo "AN-0001": 2 letras del nombre + el siguiente consecutivo del
 * prefijo. Se calcula en codigo sobre TODOS los del prefijo (no ordenando
 * como texto, donde "AN-002" queda despues de "AN-0003").
 */
export async function generarSku(db: D1Database, nombre: string): Promise<string> {
  const soloLetras = nombre.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z]/g, '');
  const prefijo = (soloLetras.slice(0, 2) || 'PR').toUpperCase();
  const { results } = await db.prepare(`SELECT sku FROM products WHERE sku LIKE ?1`).bind(`${prefijo}-%`).all<{ sku: string }>();
  let siguiente = 1;
  for (const { sku } of results) {
    const m = sku.match(/-(\d+)$/);
    if (m) siguiente = Math.max(siguiente, parseInt(m[1], 10) + 1);
  }
  return `${prefijo}-${String(siguiente).padStart(4, '0')}`;
}

/** Categoria cuya primera palabra coincide EXACTO con la del nombre (o null). Nunca inventa una. */
async function clasificarCategoria(db: D1Database, nombre: string): Promise<string | null> {
  const palabra = primeraPalabraNormalizada(nombre);
  if (!palabra) return null;
  const { results } = await db.prepare(`SELECT id, nombre FROM categories`).all<{ id: string; nombre: string }>();
  return results.find((c) => normalizarTexto(c.nombre) === palabra)?.id ?? null;
}

/** Mete en una categoria nueva las piezas cuya primera palabra coincide. Devuelve cuantas. */
export async function clasificarExistentesEn(db: D1Database, categoriaId: string, nombreCategoria: string): Promise<number> {
  const objetivo = normalizarTexto(nombreCategoria);
  if (!objetivo) return 0;
  const { results } = await db.prepare(`SELECT id, nombre FROM products`).all<{ id: string; nombre: string }>();
  const ids = results.filter((p) => primeraPalabraNormalizada(p.nombre) === objetivo).map((p) => p.id);
  for (const tanda of enTandas(ids)) {
    await db.prepare(`UPDATE products SET categoria_id = ?1 WHERE id IN (${marcadores(tanda.length, 2)})`).bind(categoriaId, ...tanda).run();
  }
  return ids.length;
}

export async function listar(db: D1Database, soloActivos: boolean): Promise<Producto[]> {
  const { results } = await db
    .prepare(`SELECT * FROM products ${soloActivos ? 'WHERE activo = 1' : ''} ORDER BY nombre ASC`)
    .all();
  return results.map((r) => aProducto(r)!);
}

export async function obtener(db: D1Database, id: string): Promise<Producto> {
  const p = aProducto(await db.prepare(`SELECT * FROM products WHERE id = ?1`).bind(id).first());
  if (!p) throw noEncontrado('Producto no encontrado.');
  return p;
}

export async function crear(db: D1Database, datos: DatosProducto, userId: string): Promise<Producto> {
  const sku = datos.sku?.trim() || (await generarSku(db, datos.nombre!));
  if (await db.prepare(`SELECT 1 FROM products WHERE sku = ?1`).bind(sku).first()) {
    throw conflicto('Ya existe un producto con ese SKU.');
  }
  const id = nuevoId();
  const t = ahora();
  await db
    .prepare(
      `INSERT INTO products (id, sku, nombre, precio_unitario, costo_unitario, material, stock, tallas, activo, categoria_id, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11)`,
    )
    .bind(
      id,
      sku,
      datos.nombre,
      datos.precioUnitario,
      datos.costoUnitario ?? 0,
      datos.material ?? 'OTRO',
      datos.stock ?? 0,
      datos.tallas === undefined ? null : JSON.stringify(normalizarTallas(datos.tallas)),
      datos.activo === false ? 0 : 1,
      await clasificarCategoria(db, datos.nombre!),
      t,
    )
    .run();
  await auditar(db, 'Product', id, 'CREATE', userId, { ...datos, sku });
  return obtener(db, id);
}

const COLUMNAS: Record<keyof Omit<DatosProducto, 'tallas' | 'activo'>, string> = {
  sku: 'sku',
  nombre: 'nombre',
  precioUnitario: 'precio_unitario',
  costoUnitario: 'costo_unitario',
  stock: 'stock',
  material: 'material',
};

export async function actualizar(db: D1Database, id: string, datos: DatosProducto, userId: string): Promise<Producto> {
  await obtener(db, id);
  const sets: string[] = [];
  const valores: unknown[] = [];
  const poner = (col: string, v: unknown) => {
    valores.push(v);
    sets.push(`${col} = ?${valores.length}`);
  };
  for (const [k, col] of Object.entries(COLUMNAS)) {
    const v = datos[k as keyof typeof COLUMNAS];
    if (v !== undefined) poner(col, v);
  }
  if (datos.tallas !== undefined) poner('tallas', JSON.stringify(normalizarTallas(datos.tallas)));
  if (datos.activo !== undefined) poner('activo', datos.activo ? 1 : 0);
  // La categoria solo se recalcula si cambia el nombre: tocar solo el stock
  // no debe reclasificar la pieza por casualidad.
  if (datos.nombre) poner('categoria_id', await clasificarCategoria(db, datos.nombre));
  poner('updated_at', ahora());
  valores.push(id);
  await db.prepare(`UPDATE products SET ${sets.join(', ')} WHERE id = ?${valores.length}`).bind(...valores).run();
  await auditar(db, 'Product', id, 'UPDATE', userId, datos);
  return obtener(db, id);
}

/** Baja logica: las ventas viejas siguen apuntando a la pieza. */
export async function darDeBaja(db: D1Database, id: string, userId: string): Promise<Producto> {
  await obtener(db, id);
  await db.prepare(`UPDATE products SET activo = 0, updated_at = ?1 WHERE id = ?2`).bind(ahora(), id).run();
  await auditar(db, 'Product', id, 'DELETE', userId);
  return obtener(db, id);
}

export async function cambiarFoto(env: Env, id: string, imageUrl: string, userId: string): Promise<Producto> {
  const anterior = await obtener(env.DB, id);
  await env.DB.prepare(`UPDATE products SET image_url = ?1, updated_at = ?2 WHERE id = ?3`).bind(imageUrl, ahora(), id).run();
  if (anterior.imageUrl && anterior.imageUrl !== imageUrl) await borrarArchivo(env, anterior.imageUrl);
  await auditar(env.DB, 'Product', id, 'UPDATE', userId, { imageUrl });
  return obtener(env.DB, id);
}

/** Cambia `activo` en lote, solo en las que estan en el estado contrario. Devuelve cuantas cambiaron. */
export async function cambiarActivoEnLote(db: D1Database, ids: string[], activo: boolean): Promise<number> {
  let total = 0;
  for (const tanda of enTandas(ids)) {
    const r = await db
      .prepare(`UPDATE products SET activo = ?1, updated_at = ?2 WHERE activo = ?3 AND id IN (${marcadores(tanda.length, 4)})`)
      .bind(activo ? 1 : 0, ahora(), activo ? 0 : 1, ...tanda)
      .run();
    total += r.meta.changes;
  }
  return total;
}

/** Ids de la lista que aparecen en alguna venta: nunca se borran de verdad. */
async function idsConVentas(db: D1Database, ids: string[]): Promise<Set<string>> {
  const con = new Set<string>();
  for (const tanda of enTandas(ids)) {
    const { results } = await db
      .prepare(`SELECT DISTINCT product_id FROM sale_items WHERE product_id IN (${marcadores(tanda.length)})`)
      .bind(...tanda)
      .all<{ product_id: string }>();
    for (const r of results) con.add(r.product_id);
  }
  return con;
}

/** Borra de verdad piezas (sin ventas) y sus fotos. */
async function borrarDeVerdad(env: Env, ids: string[]) {
  for (const tanda of enTandas(ids)) {
    const { results } = await env.DB.prepare(`SELECT image_url FROM products WHERE id IN (${marcadores(tanda.length)})`)
      .bind(...tanda)
      .all<{ image_url: string | null }>();
    await env.DB.prepare(`DELETE FROM products WHERE id IN (${marcadores(tanda.length)})`).bind(...tanda).run();
    for (const r of results) await borrarArchivo(env, r.image_url);
  }
}

/** Elimina de verdad piezas ya dadas de baja, salvo las que tengan ventas. */
export async function eliminarEnLote(env: Env, ids: string[], userId: string) {
  const inactivos: string[] = [];
  for (const tanda of enTandas(ids)) {
    const { results } = await env.DB.prepare(`SELECT id FROM products WHERE activo = 0 AND id IN (${marcadores(tanda.length)})`)
      .bind(...tanda)
      .all<{ id: string }>();
    inactivos.push(...results.map((r) => r.id));
  }
  const conVentas = await idsConVentas(env.DB, inactivos);
  const aEliminar = inactivos.filter((id) => !conVentas.has(id));
  if (aEliminar.length > 0) {
    await borrarDeVerdad(env, aEliminar);
    await auditar(env.DB, 'Product', 'eliminar-lote', 'DELETE', userId, { eliminados: aEliminar.length, omitidosPorVentas: conVentas.size });
  }
  return { eliminados: aEliminar.length, omitidosPorVentas: conVentas.size };
}

/**
 * Piezas repetidas (mismo nombre, mismo precio y foto del mismo tamaño en
 * bytes) y piezas sin foto. De cada grupo se conserva la mas antigua. La
 * vista previa y la ejecucion usan esta misma funcion: si calcularan cada
 * una por su lado, la vista previa podria mentir sobre lo que se borra.
 *
 * `incluirSinFotoEnGrupos`: para "Eliminar duplicados" (dadas de baja) las
 * repetidas SIN foto tambien se agrupan entre si, nunca con las que tienen.
 */
async function calcularLimpieza(env: Env, activo: boolean, incluirSinFotoEnGrupos = false) {
  const { results } = await env.DB.prepare(
    `SELECT id, sku, nombre, precio_unitario, image_url FROM products WHERE activo = ?1 ORDER BY created_at ASC`,
  )
    .bind(activo ? 1 : 0)
    .all<{ id: string; sku: string; nombre: string; precio_unitario: number; image_url: string | null }>();

  const sinFoto = results.filter((p) => !p.image_url);
  const tamanos = await tamanosBajo(env, 'products/');
  const SIN_FOTO = -1;
  const candidatos = incluirSinFotoEnGrupos ? results : results.filter((p) => p.image_url);

  const grupos = new Map<string, typeof results>();
  for (const p of candidatos) {
    const tamano = p.image_url ? tamanos.get(claveDeUrl(p.image_url)) : SIN_FOTO;
    if (tamano == null) continue; // tenia foto pero el archivo no esta: no se compara
    const clave = `${p.nombre.trim().toLowerCase()}|${Number(p.precio_unitario)}|${tamano}`;
    const lista = grupos.get(clave);
    if (lista) lista.push(p);
    else grupos.set(clave, [p]);
  }

  const gruposDuplicados: GrupoDuplicado[] = [];
  const idsDuplicados: string[] = [];
  for (const lista of grupos.values()) {
    if (lista.length < 2) continue;
    const [mantiene, ...resto] = lista;
    gruposDuplicados.push({
      nombre: mantiene.nombre,
      precioUnitario: Number(mantiene.precio_unitario),
      tamanoFotoBytes: mantiene.image_url ? tamanos.get(claveDeUrl(mantiene.image_url))! : SIN_FOTO,
      mantiene: { id: mantiene.id, sku: mantiene.sku },
      elimina: resto.map((p) => ({ id: p.id, sku: p.sku })),
    });
    idsDuplicados.push(...resto.map((p) => p.id));
  }
  return {
    grupos: gruposDuplicados,
    sinFoto: sinFoto.map((p) => ({ id: p.id, sku: p.sku, nombre: p.nombre })),
    idsDuplicados,
    idsSinFoto: sinFoto.map((p) => p.id),
  };
}

export async function vistaPreviaLimpieza(env: Env) {
  const { grupos, sinFoto, idsDuplicados, idsSinFoto } = await calcularLimpieza(env, true);
  return { grupos, sinFoto, totalABaja: idsDuplicados.length + idsSinFoto.length };
}

/** Da de baja (no borra) duplicados y piezas sin foto. */
export async function limpiarDuplicados(env: Env, userId: string) {
  const { idsDuplicados, idsSinFoto } = await calcularLimpieza(env, true);
  const ids = [...idsDuplicados, ...idsSinFoto];
  if (ids.length > 0) {
    await cambiarActivoEnLote(env.DB, ids, false);
    await auditar(env.DB, 'Product', 'limpieza-duplicados', 'DELETE', userId, {
      bajaDuplicados: idsDuplicados.length,
      bajaSinFoto: idsSinFoto.length,
    });
  }
  return { bajaDuplicados: idsDuplicados.length, bajaSinFoto: idsSinFoto.length };
}

export async function vistaPreviaEliminarDuplicados(env: Env) {
  const { grupos, idsDuplicados } = await calcularLimpieza(env, false, true);
  const conVentas = await idsConVentas(env.DB, idsDuplicados);
  const omitidosPorVentas: { id: string; sku: string; nombre: string }[] = [];
  let totalEliminables = 0;
  for (const g of grupos) {
    for (const p of g.elimina) {
      if (conVentas.has(p.id)) omitidosPorVentas.push({ id: p.id, sku: p.sku, nombre: g.nombre });
      else totalEliminables++;
    }
  }
  return { grupos, totalEliminables, omitidosPorVentas };
}

/** Borra de verdad los duplicados dados de baja que nunca se vendieron. */
export async function eliminarDuplicados(env: Env, userId: string) {
  const { idsDuplicados } = await calcularLimpieza(env, false, true);
  const conVentas = await idsConVentas(env.DB, idsDuplicados);
  const aEliminar = idsDuplicados.filter((id) => !conVentas.has(id));
  if (aEliminar.length > 0) {
    await borrarDeVerdad(env, aEliminar);
    await auditar(env.DB, 'Product', 'eliminar-duplicados', 'DELETE', userId, { eliminados: aEliminar.length, omitidosPorVentas: conVentas.size });
  }
  return { eliminados: aEliminar.length, omitidosPorVentas: conVentas.size };
}

