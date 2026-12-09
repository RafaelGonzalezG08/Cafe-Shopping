import bcrypt from 'bcryptjs';
import { errorDatos, noEncontrado, prohibido } from '../errores';

/**
 * Confirmacion con la clave de quien hace algo sensible (borrar un gasto, un
 * abono, una venta). Aunque ya tenga la sesion abierta, se le vuelve a pedir.
 */
export async function verificarClave(
  db: D1Database,
  userId: string,
  clave: unknown,
  { faltaMsg = 'Debes ingresar tu clave.', malaMsg = 'Clave incorrecta.' } = {},
) {
  if (typeof clave !== 'string' || clave.length < 1) throw errorDatos(faltaMsg);
  const u = await db.prepare(`SELECT password_hash FROM users WHERE id = ?1`).bind(userId).first<{ password_hash: string }>();
  if (!u) throw noEncontrado('Usuario no encontrado.');
  if (!(await bcrypt.compare(clave, u.password_hash))) throw prohibido(malaMsg);
}
