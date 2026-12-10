import { Hono } from 'hono';
import type { AppEnv } from '../tipos';
import { Rol } from '../enums';
import { requiereRol, requiereSesion } from '../auth/middleware';
import { guardarEstado } from '../comun/estado';
import { CLAVE_ORIGEN_API, generarCatalogo } from './servicio';

// Publicar el catalogo expone precios a internet: es decision del dueño (ADMIN).
export const rutasCatalogo = new Hono<AppEnv>();
rutasCatalogo.use('*', requiereSesion, requiereRol(Rol.ADMIN));

/** Boton manual: siempre re-publica, aunque nada haya cambiado. */
rutasCatalogo.post('/generar', async (c) => {
  const origen = new URL(c.req.url).origin;
  await guardarEstado(c.env.DB, CLAVE_ORIGEN_API, origen);
  return c.json(await generarCatalogo(c.env, origen, true), 201);
});

/**
 * Fotos del catalogo publico, SIN token (la pagina la ve cualquiera). Solo
 * fotos de productos, portadas de categoria y el logo: nunca facturas ni nada
 * mas del almacenamiento.
 * Las claves llevan la fecha de subida, asi que una foto nunca cambia bajo la
 * misma direccion y se puede guardar en cache mucho tiempo.
 */
export const fotosCatalogo = new Hono<AppEnv>();
fotosCatalogo.get('/*', async (c) => {
  const clave = decodeURIComponent(new URL(c.req.url).pathname.replace(/^\/catalogo\/fotos\//, ''));
  if (!/^(products|branding|categorias)\/[^/]+$/.test(clave)) return c.json({ message: 'No encontrado' }, 404);
  const objeto = await c.env.ARCHIVOS.get(clave);
  if (!objeto) return c.json({ message: 'No encontrado' }, 404);
  const headers = new Headers();
  objeto.writeHttpMetadata(headers);
  headers.set('etag', objeto.httpEtag);
  headers.set('cache-control', 'public, max-age=31536000, immutable');
  return new Response(objeto.body, { headers });
});
