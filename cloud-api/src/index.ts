import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { verify } from 'hono/jwt';
import type { AppEnv } from './tipos';
import { manejarError, rutaNoEncontrada } from './errores';
import { rutasAuth } from './auth/rutas';
import { rutasUsuarios } from './usuarios/rutas';
import { rutasProductos } from './productos/rutas';
import { rutasCategorias } from './categorias/rutas';
import { rutasClientes } from './clientes/rutas';
import { rutasVentas } from './ventas/rutas';

// API de Cafe Shopping en Cloudflare Workers. Mismas rutas que el backend
// de escritorio (/api/... y /uploads/...), asi el frontend solo cambia la
// direccion.
const api = new Hono<AppEnv>();
api.get('/health', (c) => c.json({ status: 'ok', timestamp: new Date().toISOString() }));
api.route('/auth', rutasAuth);
api.route('/users', rutasUsuarios);
api.route('/products', rutasProductos);
api.route('/categories', rutasCategorias);
api.route('/clients', rutasClientes);
api.route('/sales', rutasVentas);

const app = new Hono<AppEnv>();
app.use('*', cors({ origin: '*', allowHeaders: ['Authorization', 'Content-Type'], maxAge: 86400 }));
app.onError(manejarError);
app.notFound(rutaNoEncontrada);
app.route('/api', api);

/**
 * Fotos, logo y facturas desde R2. Mismo candado que el backend de
 * escritorio: hace falta un token valido, por header o por ?token= (un <img>
 * no puede mandar el header Authorization).
 */
app.get('/uploads/*', async (c) => {
  const header = c.req.header('Authorization');
  const token = header?.startsWith('Bearer ') ? header.slice(7) : c.req.query('token');
  try {
    if (!token) throw new Error();
    await verify(token, c.env.JWT_SECRET, 'HS256');
  } catch {
    return c.json({ message: 'No autorizado' }, 401);
  }
  const clave = decodeURIComponent(new URL(c.req.url).pathname.slice('/uploads/'.length));
  const objeto = await c.env.ARCHIVOS.get(clave);
  if (!objeto) return c.json({ message: 'No encontrado' }, 404);
  const headers = new Headers();
  objeto.writeHttpMetadata(headers);
  headers.set('etag', objeto.httpEtag);
  // Privado: lleva el token en la URL, no debe quedar en caches compartidas.
  headers.set('cache-control', 'private, max-age=3600');
  return new Response(objeto.body, { headers });
});

export default app;
