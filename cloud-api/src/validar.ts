import { errorDatos } from './errores';

// Validacion de cuerpos con los MISMOS mensajes que daban los DTO de
// class-validator del backend de escritorio. Sin libreria: son pocas reglas.

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type Regla = (valor: unknown) => string | null;

export const texto =
  (min = 0, msg?: string): Regla =>
  (v) =>
    typeof v !== 'string' ? (msg ?? 'Debe ser texto.') : v.length < min ? (msg ?? `Minimo ${min} caracteres.`) : null;

export const email =
  (msg = 'Debes ingresar un correo valido.'): Regla =>
  (v) =>
    typeof v === 'string' && EMAIL.test(v) ? null : msg;

export const booleano =
  (msg = 'Debe ser verdadero o falso.'): Regla =>
  (v) =>
    typeof v === 'boolean' ? null : msg;

export const unoDe =
  <T extends string>(valores: readonly T[], msg: string): Regla =>
  (v) =>
    valores.includes(v as T) ? null : msg;

export const opcional =
  (regla: Regla): Regla =>
  (v) =>
    v === undefined || v === null ? null : regla(v);

/**
 * Valida el cuerpo contra las reglas y devuelve solo los campos conocidos
 * (como whitelist + forbidNonWhitelisted del ValidationPipe: un campo de mas
 * es un error, no se ignora en silencio).
 */
export function validar<T extends Record<string, unknown>>(
  cuerpo: unknown,
  reglas: { [K in keyof T]: Regla },
): T {
  if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) throw errorDatos('El cuerpo de la peticion no es valido.');
  const datos = cuerpo as Record<string, unknown>;
  const errores: string[] = [];
  for (const k of Object.keys(datos)) {
    if (!(k in reglas)) errores.push(`property ${k} should not exist`);
  }
  for (const [k, regla] of Object.entries(reglas) as [string, Regla][]) {
    const e = regla(datos[k]);
    if (e) errores.push(e);
  }
  if (errores.length) throw errorDatos(errores);
  return datos as T;
}
