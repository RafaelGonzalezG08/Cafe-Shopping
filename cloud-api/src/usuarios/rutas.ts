import { Hono } from 'hono';
import bcrypt from 'bcryptjs';
import type { AppEnv } from '../tipos';
import { Rol } from '../enums';
import { errorDatos, noEncontrado, prohibido } from '../errores';
import { ahora, auditar, filas } from '../db';
import { booleano, texto, validar } from '../validar';
import { requiereRol, requiereSesion } from '../auth/middleware';

// Puerto de backend/src/users (mismas reglas y mensajes).
export const rutasUsuarios = new Hono<AppEnv>();
rutasUsuarios.use('*', requiereSesion);

rutasUsuarios.get('/', requiereRol(Rol.ADMIN), async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT id, nombre, email, role, activo, created_at FROM users ORDER BY nombre ASC`,
  ).all();
  return c.json(filas(results, { fechas: ['createdAt'], booleanos: ['activo'] }));
});

/**
 * Cambio de la PROPIA clave (abierto a cualquier rol; el usuario sale del
 * token). Pide la actual aunque la sesion este iniciada: si alguien deja la
 * caja abierta, no puede cambiarla y dejar al dueño fuera.
 */
rutasUsuarios.patch('/me/password', async (c) => {
  const dto = validar<{ passwordActual: string; passwordNueva: string }>(await c.req.json(), {
    passwordActual: texto(1, 'Debes escribir tu clave actual.'),
    passwordNueva: texto(6, 'La clave nueva debe tener al menos 6 caracteres.'),
  });
  const { userId } = c.get('usuario');
  const user = await c.env.DB.prepare(`SELECT password_hash FROM users WHERE id = ?1`)
    .bind(userId)
    .first<{ password_hash: string }>();
  if (!user) throw noEncontrado('Usuario no encontrado.');
  if (!(await bcrypt.compare(dto.passwordActual, user.password_hash))) {
    throw prohibido('La clave actual no es correcta.');
  }
  await c.env.DB.prepare(`UPDATE users SET password_hash = ?1, updated_at = ?2 WHERE id = ?3`)
    .bind(await bcrypt.hash(dto.passwordNueva, 10), ahora(), userId)
    .run();
  // Nunca se registra la clave, solo que hubo un cambio.
  await auditar(c.env.DB, 'User', userId, 'UPDATE', userId, { accion: 'cambio-de-clave' });
  return c.json({ ok: true });
});

/**
 * Activa/desactiva un usuario. Desactivar corta su sesion al instante
 * (requiereSesion revisa "activo"), asi que no se permite desactivarse a uno
 * mismo ni dejar al negocio sin ningun administrador activo.
 */
rutasUsuarios.patch('/:id/activo', requiereRol(Rol.ADMIN), async (c) => {
  const id = c.req.param('id');
  const { activo } = validar<{ activo: boolean }>(await c.req.json(), { activo: booleano() });
  const actual = c.get('usuario').userId;
  const user = await c.env.DB.prepare(`SELECT role FROM users WHERE id = ?1`).bind(id).first<{ role: string }>();
  if (!user) throw noEncontrado('Usuario no encontrado.');

  if (!activo) {
    if (id === actual) throw errorDatos('No puedes desactivar tu propia cuenta.');
    if (user.role === Rol.ADMIN) {
      const otros = await c.env.DB.prepare(
        `SELECT COUNT(*) AS n FROM users WHERE role = 'ADMIN' AND activo = 1 AND id != ?1`,
      )
        .bind(id)
        .first<number>('n');
      if (!otros) {
        throw errorDatos('No puedes desactivar el unico administrador activo: nadie podria volver a entrar.');
      }
    }
  }

  await c.env.DB.prepare(`UPDATE users SET activo = ?1, updated_at = ?2 WHERE id = ?3`)
    .bind(activo ? 1 : 0, ahora(), id)
    .run();
  const actualizado = await c.env.DB.prepare(`SELECT id, nombre, email, role, activo FROM users WHERE id = ?1`).bind(id).all();
  await auditar(c.env.DB, 'User', id, 'UPDATE', actual, { activo });
  return c.json(filas(actualizado.results, { booleanos: ['activo'] })[0]);
});
