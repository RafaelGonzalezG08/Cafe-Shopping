import { Hono } from 'hono';
import type { Context } from 'hono';
import type { AppEnv } from '../tipos';
import { Rol } from '../enums';
import { errorDatos } from '../errores';
import { auditar } from '../db';
import { requiereRol, requiereSesion } from '../auth/middleware';
import { extensionDeImagen, MAX_IMAGEN_BYTES, subirArchivo } from '../comun/archivos';
import * as productos from './servicio';

// Puerto de backend/src/products/products.controller.ts. La exportacion a
// Excel se hace en el dispositivo (generar un .xlsx no entra en 10 ms de CPU).
export const rutasProductos = new Hono<AppEnv>();
rutasProductos.use('*', requiereSesion);
const soloAdmin = requiereRol(Rol.ADMIN);
const esAdmin = (c: Context<AppEnv>) => c.get('usuario').role === Rol.ADMIN;

async function idsDelCuerpo(c: Context<AppEnv>): Promise<string[]> {
  const { ids } = ((await c.req.json().catch(() => ({}))) ?? {}) as { ids?: unknown };
  if (!Array.isArray(ids) || ids.length < 1) throw errorDatos('Selecciona al menos una pieza.');
  if (ids.some((x) => typeof x !== 'string')) throw errorDatos('each value in ids must be a string');
  return ids as string[];
}

/**
 * Foto del formulario, si vino. La foto ya llega optimizada desde el
 * dispositivo (reducida y en WebP): redimensionarla aqui no entra en el
 * presupuesto de CPU del plan gratis.
 */
async function guardarFotoSiVino(c: Context<AppEnv>, id: string, archivo: unknown) {
  if (!(archivo instanceof File)) return null;
  if (!archivo.type.startsWith('image/')) throw errorDatos('El archivo debe ser una imagen.');
  if (archivo.size > MAX_IMAGEN_BYTES) throw errorDatos('La imagen es demasiado grande.');
  const clave = `products/${id}-${Date.now()}.${extensionDeImagen(archivo.type)}`;
  const url = await subirArchivo(c.env, clave, await archivo.arrayBuffer(), archivo.type);
  return productos.cambiarFoto(c.env, id, url, c.get('usuario').userId);
}

rutasProductos.get('/', async (c) => {
  const lista = await productos.listar(c.env.DB, c.req.query('all') !== 'true');
  return c.json(lista.map((p) => productos.sinCostoSiNoAdmin(p, esAdmin(c))));
});

// Rutas fijas ANTES de /:id, o "duplicados" se tomaria como un id.
rutasProductos.get('/duplicados/vista-previa', soloAdmin, async (c) => c.json(await productos.vistaPreviaLimpieza(c.env)));
rutasProductos.post('/duplicados/limpiar', soloAdmin, async (c) =>
  c.json(await productos.limpiarDuplicados(c.env, c.get('usuario').userId), 201),
);
rutasProductos.get('/duplicados/vista-previa-eliminar', soloAdmin, async (c) =>
  c.json(await productos.vistaPreviaEliminarDuplicados(c.env)),
);
rutasProductos.post('/duplicados/eliminar', soloAdmin, async (c) =>
  c.json(await productos.eliminarDuplicados(c.env, c.get('usuario').userId), 201),
);

rutasProductos.post('/bulk/baja', soloAdmin, async (c) => {
  const actualizados = await productos.cambiarActivoEnLote(c.env.DB, await idsDelCuerpo(c), false);
  if (actualizados > 0) {
    await auditarLote(c, 'baja-lote', 'DELETE', actualizados);
  }
  return c.json({ actualizados }, 201);
});
rutasProductos.post('/bulk/reactivar', soloAdmin, async (c) => {
  const actualizados = await productos.cambiarActivoEnLote(c.env.DB, await idsDelCuerpo(c), true);
  if (actualizados > 0) {
    await auditarLote(c, 'reactivar-lote', 'UPDATE', actualizados);
  }
  return c.json({ actualizados }, 201);
});
rutasProductos.post('/bulk/eliminar', soloAdmin, async (c) =>
  c.json(await productos.eliminarEnLote(c.env, await idsDelCuerpo(c), c.get('usuario').userId), 201),
);

rutasProductos.get('/:id', async (c) =>
  c.json(productos.sinCostoSiNoAdmin(await productos.obtener(c.env.DB, c.req.param('id')), esAdmin(c))),
);

rutasProductos.post('/', soloAdmin, async (c) => {
  const form = await c.req.parseBody();
  const creado = await productos.crear(c.env.DB, productos.leerDatosProducto(form, { parcial: false }), c.get('usuario').userId);
  return c.json((await guardarFotoSiVino(c, creado.id, form.file)) ?? creado, 201);
});

rutasProductos.put('/:id', soloAdmin, async (c) => {
  const id = c.req.param('id');
  // "Reactivar" en Productos manda JSON ({activo: true}); el formulario de edicion, multipart.
  const form = (c.req.header('content-type') ?? '').includes('application/json')
    ? (((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>)
    : await c.req.parseBody();
  const actualizado = await productos.actualizar(c.env.DB, id, productos.leerDatosProducto(form, { parcial: true }), c.get('usuario').userId);
  return c.json((await guardarFotoSiVino(c, id, form.file)) ?? actualizado);
});

rutasProductos.delete('/:id', soloAdmin, async (c) =>
  c.json(await productos.darDeBaja(c.env.DB, c.req.param('id'), c.get('usuario').userId)),
);

/**
 * "Mejorar foto": quita el fondo con el servicio de imagenes de Cloudflare
 * (modelo BiRefNet; 5.000 gratis al mes en el plan gratis y, si se pasa,
 * deja de funcionar hasta el mes siguiente sin cobrar). Devuelve un PNG
 * transparente; el fondo de estudio, la sombra y la luz los pone el
 * dispositivo (frontend/src/lib/mejorarFoto.ts), sin gastar mas.
 * No guarda nada: la foto se sube despues por la ruta normal, si el usuario
 * elige la mejorada.
 */
rutasProductos.post('/foto-sin-fondo', soloAdmin, async (c) => {
  if (!c.env.IMAGES) throw errorDatos('Mejorar fotos no esta disponible en este servidor.');
  const form = await c.req.parseBody();
  const imagen = form.imagen;
  if (!(imagen instanceof File)) throw errorDatos('No se recibio la foto.');
  if (!imagen.type.startsWith('image/')) throw errorDatos('El archivo no es una imagen.');
  if (imagen.size > MAX_IMAGEN_BYTES) throw errorDatos('La foto es demasiado grande.');
  try {
    // `segment` todavia no esta en los tipos de workers-types.
    const resultado = await c.env.IMAGES.input(imagen.stream())
      .transform({ segment: 'foreground' } as ImageTransform)
      .output({ format: 'image/png' });
    const r = resultado.response();
    return new Response(r.body, { headers: { 'content-type': 'image/png', 'cache-control': 'no-store' } });
  } catch (e) {
    const texto = String((e as Error)?.message ?? e);
    console.warn(`No se pudo quitar el fondo: ${texto}`);
    if (/9422/.test(texto)) {
      throw errorDatos('Se acabaron las mejoras de fotos gratis de este mes. Vuelven el dia 1.');
    }
    throw errorDatos('No se pudo quitar el fondo de esta foto. Prueba con otra.');
  }
});

rutasProductos.post('/:id/photo', soloAdmin, async (c) => {
  const id = c.req.param('id');
  await productos.obtener(c.env.DB, id);
  const form = await c.req.parseBody();
  if (!(form.file instanceof File)) throw errorDatos('No se recibio ningun archivo.');
  return c.json(await guardarFotoSiVino(c, id, form.file), 201);
});

async function auditarLote(c: Context<AppEnv>, entidad: string, accion: 'DELETE' | 'UPDATE', cantidad: number) {
  await auditar(c.env.DB, 'Product', entidad, accion, c.get('usuario').userId, { cantidad });
}
