import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';

/**
 * Error con mensaje para el usuario. La respuesta tiene la MISMA forma que la
 * del backend de escritorio (common/filters/http-exception.filter.ts), asi el
 * frontend no cambia: { statusCode, path, timestamp, message, detalle? }.
 */
export class ErrorApi extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    message: string | string[],
    readonly detalle?: unknown,
  ) {
    super(Array.isArray(message) ? message.join(' ') : message);
    this.mensaje = message;
  }
  readonly mensaje: string | string[];
}

export const errorDatos = (msg: string | string[]) => new ErrorApi(400, msg);
export const noAutorizado = (msg = 'No autorizado.', detalle?: unknown) => new ErrorApi(401, msg, detalle);
export const prohibido = (msg: string) => new ErrorApi(403, msg);
export const noEncontrado = (msg: string) => new ErrorApi(404, msg);
export const conflicto = (msg: string, detalle?: unknown) => new ErrorApi(409, msg, detalle);

function cuerpo(c: Context, status: number, message: unknown, detalle?: unknown) {
  return {
    statusCode: status,
    path: new URL(c.req.url).pathname,
    timestamp: new Date().toISOString(),
    message,
    ...(detalle !== undefined ? { detalle } : {}),
  };
}

/** Traduce los errores de SQLite/D1 a mensajes legibles, como hacia el filtro de Prisma. */
function traducirErrorD1(mensaje: string): string | null {
  if (/UNIQUE constraint failed/i.test(mensaje)) return 'Ya existe un registro con ese valor unico.';
  if (/FOREIGN KEY constraint failed/i.test(mensaje)) {
    return 'La operacion hace referencia a un registro que ya no existe o que todavia esta en uso.';
  }
  return null;
}

export function manejarError(err: Error, c: Context) {
  if (err instanceof ErrorApi) {
    return c.json(cuerpo(c, err.status, err.mensaje, err.detalle), err.status);
  }
  const d1 = traducirErrorD1(String(err?.message ?? ''));
  if (d1) return c.json(cuerpo(c, 400, d1), 400);
  console.error(`${c.req.method} ${c.req.url} -> 500`, err);
  return c.json(cuerpo(c, 500, 'Ocurrio un error inesperado en el servidor.'), 500);
}

export function rutaNoEncontrada(c: Context) {
  return c.json(cuerpo(c, 404, `Cannot ${c.req.method} ${new URL(c.req.url).pathname}`), 404);
}
