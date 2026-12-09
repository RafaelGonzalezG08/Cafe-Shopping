import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { AppEnv } from './tipos';
import { manejarError, rutaNoEncontrada } from './errores';
import { rutasAuth } from './auth/rutas';
import { rutasUsuarios } from './usuarios/rutas';

// API de Cafe Shopping en Cloudflare Workers. Mismas rutas que el backend
// de escritorio (/api/...), asi el frontend solo cambia la direccion.
const app = new Hono<AppEnv>().basePath('/api');

app.use('*', cors({ origin: '*', allowHeaders: ['Authorization', 'Content-Type'], maxAge: 86400 }));
app.onError(manejarError);
app.notFound(rutaNoEncontrada);

app.get('/health', (c) => c.json({ status: 'ok', timestamp: new Date().toISOString() }));
app.route('/auth', rutasAuth);
app.route('/users', rutasUsuarios);

export default app;
