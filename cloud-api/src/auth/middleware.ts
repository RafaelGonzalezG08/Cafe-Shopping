import { createMiddleware } from 'hono/factory';
import { verify } from 'hono/jwt';
import type { AppEnv } from '../tipos';
import type { Rol } from '../enums';
import { noAutorizado, prohibido } from '../errores';
import { ahora } from '../db';
import { mensajeCierre, motivoVencimiento } from './sesiones';

const sesionInvalida = (motivo: string | null) =>
  noAutorizado(mensajeCierre(motivo), { codigo: 'SESION_CERRADA', motivo });

/**
 * Exige un token valido de una sesion abierta (igual que JwtStrategy en el
 * backend): el usuario existe y esta activo, y su sesion no se cerro ni
 * vencio. Si vencio, la cierra aqui mismo.
 */
export const requiereSesion = createMiddleware<AppEnv>(async (c, next) => {
  const header = c.req.header('Authorization');
  const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
  if (!token) throw noAutorizado();

  let payload: Record<string, unknown>;
  try {
    payload = await verify(token, c.env.JWT_SECRET, 'HS256');
  } catch {
    throw noAutorizado('La sesion ya no es valida. Vuelve a iniciar sesion.');
  }

  const sid = typeof payload.sid === 'string' ? payload.sid : null;
  const fila = sid
    ? await c.env.DB.prepare(
        `SELECT s.user_id, s.ultimo_latido, s.ultima_interaccion, s.cerrada_en, s.motivo_cierre,
                u.email, u.role, u.nombre, u.activo
         FROM sesiones s JOIN users u ON u.id = s.user_id
         WHERE s.id = ?1`,
      )
        .bind(sid)
        .first<{
          user_id: string;
          ultimo_latido: number;
          ultima_interaccion: number;
          cerrada_en: number | null;
          motivo_cierre: string | null;
          email: string;
          role: Rol;
          nombre: string;
          activo: number;
        }>()
    : null;

  if (!fila || fila.user_id !== payload.sub || !fila.activo) throw sesionInvalida(null);
  if (fila.cerrada_en) throw sesionInvalida(fila.motivo_cierre);
  const vencida = motivoVencimiento({
    ultimoLatido: new Date(fila.ultimo_latido),
    ultimaInteraccion: new Date(fila.ultima_interaccion),
    cerradaEn: null,
  });
  if (vencida) {
    await c.env.DB.prepare(`UPDATE sesiones SET cerrada_en = ?1, motivo_cierre = ?2 WHERE id = ?3 AND cerrada_en IS NULL`)
      .bind(ahora(), vencida, sid)
      .run();
    throw sesionInvalida(vencida);
  }

  c.set('usuario', { userId: fila.user_id, email: fila.email, role: fila.role, nombre: fila.nombre, sesionId: sid! });
  await next();
});

/** Restringe la ruta a ciertos roles (como @Roles + RolesGuard). */
export const requiereRol = (...roles: Rol[]) =>
  createMiddleware<AppEnv>(async (c, next) => {
    const rol = c.get('usuario').role;
    if (!roles.includes(rol)) {
      throw prohibido(`Tu rol (${rol ?? 'sin rol'}) no tiene permiso para esta accion.`);
    }
    await next();
  });
