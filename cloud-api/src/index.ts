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
import { rutasFacturas } from './facturas/rutas';
import { marcarVencidas, rutasCobros } from './cobros/rutas';
import { rutasGastos } from './gastos/rutas';
import { rutasPedidos } from './pedidos/rutas';
import { rutasAjustes } from './ajustes/rutas';
import { rutasReportes } from './reportes/rutas';
import { rutasPedidosWeb } from './pedidos-web/rutas';
import { revisarRelevo } from './pedidos-web/relevo';
import { fotosCatalogo, rutasCatalogo } from './catalogo/rutas';
import { regenerarSiCambio } from './catalogo/servicio';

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
api.route('/invoices', rutasFacturas);
api.route('/client-debts', rutasCobros);
api.route('/expenses', rutasGastos);
api.route('/orders', rutasPedidos);
api.route('/settings', rutasAjustes);
api.route('/reports', rutasReportes);
api.route('/web-orders', rutasPedidosWeb);
api.route('/catalogo', rutasCatalogo);

const app = new Hono<AppEnv>();
app.use('*', cors({ origin: '*', allowHeaders: ['Authorization', 'Content-Type'], maxAge: 86400 }));
app.onError(manejarError);
app.notFound(rutaNoEncontrada);
app.route('/api', api);
app.route('/catalogo/fotos', fotosCatalogo);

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

/**
 * Debe coincidir con wrangler.jsonc -> triggers.crons. SIN export: el runtime
 * trata cada export del modulo principal como un punto de entrada del Worker y
 * rechaza un texto ("Incorrect type for map entry 'CRON_DIARIO'").
 */
const CRON_DIARIO = '0 5 * * *';

/**
 * Tareas programadas (Cron Triggers, ver wrangler.jsonc). Reemplazan los
 * @Cron del backend de escritorio, que solo corrian con la PC encendida.
 */
async function programado(evento: ScheduledController, env: AppEnv['Bindings'], _ctx: ExecutionContext) {
  if (evento.cron === CRON_DIARIO) {
    const vencidas = await marcarVencidas(env.DB);
    if (vencidas > 0) console.log(`${vencidas} deuda(s) marcadas como VENCIDA.`);
    return;
  }
  const r = await revisarRelevo(env);
  if (r.pedidos || r.ventas) console.log(`Relevo: ${r.pedidos} pedido(s) y ${r.ventas} venta(s) web creados.`);
  // El catalogo se republica solo cuando algo cambio (precio, foto, stock...).
  const cat = await regenerarSiCambio(env).catch((e) => ({ ok: false, error: String(e) }));
  if (cat && !cat.ok) console.warn(`No se pudo actualizar el catalogo: ${cat.error}`);
}

export default { fetch: app.fetch, scheduled: programado } satisfies ExportedHandler<AppEnv['Bindings']>;
