import type { Env } from '../tipos';

// Archivos (fotos de productos, logo, facturas) en R2. Se guardan con la MISMA
// clave que tenian en la carpeta uploads/ de la app de escritorio, y la URL
// guardada en la base sigue siendo "/uploads/<clave>": asi las filas copiadas
// de la base real apuntan a sus archivos sin cambiar nada.

/** Fotos ya optimizadas en el dispositivo; el techo es solo para no aceptar cualquier cosa. */
export const MAX_IMAGEN_BYTES = 8 * 1024 * 1024;

export async function subirArchivo(env: Env, clave: string, datos: ArrayBuffer | Uint8Array, tipo: string): Promise<string> {
  await env.ARCHIVOS.put(clave, datos, { httpMetadata: { contentType: tipo } });
  return `/uploads/${clave}`;
}

/** Clave de R2 a partir de la URL guardada ("/uploads/x", o con host delante). */
export function claveDeUrl(url: string): string {
  const marca = '/uploads/';
  const i = url.indexOf(marca);
  return (i === -1 ? url : url.slice(i + marca.length)).split('?')[0];
}

export async function borrarArchivo(env: Env, url: string | null | undefined) {
  if (!url) return;
  await env.ARCHIVOS.delete(claveDeUrl(url)).catch(() => undefined);
}

/**
 * Tamaño en bytes de cada archivo bajo un prefijo, con list() (hasta 1000 por
 * llamada): pedirlos uno por uno con head() pasaria el tope de 50
 * subpeticiones por invocacion del plan gratis.
 */
export async function tamanosBajo(env: Env, prefijo: string): Promise<Map<string, number>> {
  const tamanos = new Map<string, number>();
  let cursor: string | undefined;
  do {
    const r = await env.ARCHIVOS.list({ prefix: prefijo, cursor, limit: 1000 });
    for (const o of r.objects) tamanos.set(o.key, o.size);
    cursor = r.truncated ? r.cursor : undefined;
  } while (cursor);
  return tamanos;
}

/** Extension para la clave a partir del tipo MIME de la imagen. */
export function extensionDeImagen(tipo: string): string {
  const sub = tipo.split('/')[1]?.split(';')[0] ?? 'webp';
  return sub === 'jpeg' ? 'jpg' : sub.replace(/[^a-z0-9]/g, '') || 'webp';
}
