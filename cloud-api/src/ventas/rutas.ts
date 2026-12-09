import { Hono } from 'hono';
import type { AppEnv } from '../tipos';
import { Rol } from '../enums';
import { requiereRol, requiereSesion } from '../auth/middleware';
import * as ventas from './servicio';
import { mensajeVenta } from '../facturas/rutas';

// Puerto de backend/src/sales/sales.controller.ts.
export const rutasVentas = new Hono<AppEnv>();
rutasVentas.use('*', requiereSesion);
const soloAdmin = requiereRol(Rol.ADMIN);
const cuerpo = async (c: { req: { json: () => Promise<unknown> } }) =>
  ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;

rutasVentas.post('/', async (c) =>
  c.json(await ventas.crearVenta(c.env.DB, ventas.leerVenta(await c.req.json().catch(() => null)), c.get('usuario').userId), 201),
);

rutasVentas.get('/', async (c) =>
  c.json(await ventas.listarVentas(c.env.DB, { from: c.req.query('from'), to: c.req.query('to'), clientId: c.req.query('clientId') })),
);

rutasVentas.get('/:id', async (c) => c.json(await ventas.obtenerVenta(c.env.DB, c.req.param('id'))));

rutasVentas.put('/:id', soloAdmin, async (c) =>
  c.json(await ventas.corregirVenta(c.env.DB, c.req.param('id'), await cuerpo(c), c.get('usuario').userId)),
);

// DELETE con cuerpo: la clave del admin no debe ir en la URL (quedaria en logs e historial).
rutasVentas.delete('/:id', soloAdmin, async (c) =>
  c.json(await ventas.eliminarVenta(c.env, c.req.param('id'), await cuerpo(c), c.get('usuario').userId)),
);

/** Envio de la factura por WhatsApp: en la nube siempre directo desde el dispositivo (ver facturas/rutas.ts). */
rutasVentas.post('/:id/send-invoice-whatsapp', async (c) => c.json(await mensajeVenta(c.env.DB, c.req.param('id')), 201));
