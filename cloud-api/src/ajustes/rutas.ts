import { Hono } from 'hono';
import type { AppEnv } from '../tipos';
import { Rol } from '../enums';
import { errorDatos } from '../errores';
import { ahora, auditar, fila } from '../db';
import { requiereRol, requiereSesion } from '../auth/middleware';
import { borrarArchivo, extensionDeImagen, MAX_IMAGEN_BYTES, subirArchivo } from '../comun/archivos';

// Puerto de backend/src/settings.
export const rutasAjustes = new Hono<AppEnv>();
rutasAjustes.use('*', requiereSesion);
const soloAdmin = requiereRol(Rol.ADMIN);

/** Claves secretas del perfil: solo las ve ADMIN (un cajero no necesita el token de Cloudflare). */
const SECRETOS = ['relevoPedidosClave', 'cloudflareApiToken'] as const;

async function perfil(db: D1Database) {
  let p = await db.prepare(`SELECT * FROM business_profile LIMIT 1`).first();
  if (!p) {
    // La migracion 0002 lo crea; esto es por si alguien lo borro a mano.
    await db.prepare(`INSERT INTO business_profile (id, updated_at) VALUES ('perfil-negocio', ?1)`).bind(ahora()).run();
    p = await db.prepare(`SELECT * FROM business_profile LIMIT 1`).first();
  }
  return fila<Record<string, unknown>>(p, { fechas: ['updatedAt'] })!;
}

const sinSecretos = (p: Record<string, unknown>, esAdmin: boolean) =>
  esAdmin ? p : Object.fromEntries(Object.entries(p).filter(([k]) => !(SECRETOS as readonly string[]).includes(k)));

const TEXTOS = [
  'logoUrl',
  'direccion',
  'identifFiscal',
  'telefonoWhatsapp',
  'descripcionWeb',
  'datosPago',
  'relevoPedidosUrl',
  'relevoPedidosClave',
  'cloudflareApiToken',
  'cloudflareAccountId',
  'cloudflarePagesProject',
] as const;
const columna = (k: string) => k.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`);

function urlValida(v: string) {
  try {
    const u = new URL(v);
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.hostname.includes('.');
  } catch {
    return false;
  }
}

rutasAjustes.get('/business-profile', async (c) => c.json(sinSecretos(await perfil(c.env.DB), c.get('usuario').role === Rol.ADMIN)));

rutasAjustes.put('/business-profile', soloAdmin, async (c) => {
  const b = ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  const errores = Object.keys(b)
    .filter((k) => k !== 'nombre' && k !== 'tasaImpuesto' && !(TEXTOS as readonly string[]).includes(k))
    .map((k) => `property ${k} should not exist`);
  if (typeof b.nombre !== 'string' || b.nombre.length < 2) errores.push('nombre must be longer than or equal to 2 characters');
  if (typeof b.tasaImpuesto !== 'number' || b.tasaImpuesto < 0 || b.tasaImpuesto > 1) {
    errores.push('tasaImpuesto must not be less than 0 and not greater than 1');
  }
  for (const k of TEXTOS) if (b[k] != null && typeof b[k] !== 'string') errores.push(`${k} must be a string`);
  // Vacio = "no usar el relevo"; si viene algo, tiene que ser una URL completa.
  if (typeof b.relevoPedidosUrl === 'string' && b.relevoPedidosUrl && !urlValida(b.relevoPedidosUrl)) {
    errores.push(
      'La URL del relevo no es valida. Tiene que empezar con https:// y ser la direccion completa de tu Worker de Cloudflare.',
    );
  }
  if (errores.length) throw errorDatos(errores);

  const actual = await perfil(c.env.DB);
  const campos = ['nombre', 'tasaImpuesto', ...TEXTOS.filter((k) => b[k] !== undefined)];
  await c.env.DB.prepare(
    `UPDATE business_profile SET ${campos.map((k, i) => `${columna(k)} = ?${i + 1}`).join(', ')}, updated_at = ?${campos.length + 1} WHERE id = ?${campos.length + 2}`,
  )
    .bind(...campos.map((k) => b[k] ?? null), ahora(), actual.id)
    .run();
  await auditar(c.env.DB, 'BusinessProfile', actual.id as string, 'UPDATE', c.get('usuario').userId, b);
  return c.json(await perfil(c.env.DB));
});

/** Logo del negocio (menu lateral y facturas). Llega ya reducido desde el dispositivo. */
rutasAjustes.post('/business-profile/logo', soloAdmin, async (c) => {
  const form = await c.req.parseBody();
  const archivo = form.file;
  if (!(archivo instanceof File)) throw errorDatos('No se recibio ningun archivo.');
  if (!archivo.type.startsWith('image/')) throw errorDatos('El archivo debe ser una imagen.');
  if (archivo.size > MAX_IMAGEN_BYTES) throw errorDatos('La imagen es demasiado grande.');
  const actual = await perfil(c.env.DB);
  const url = await subirArchivo(c.env, `branding/logo-${Date.now()}.${extensionDeImagen(archivo.type)}`, await archivo.arrayBuffer(), archivo.type);
  await c.env.DB.prepare(`UPDATE business_profile SET logo_url = ?1, updated_at = ?2 WHERE id = ?3`).bind(url, ahora(), actual.id).run();
  if (actual.logoUrl && actual.logoUrl !== url) await borrarArchivo(c.env, actual.logoUrl as string);
  await auditar(c.env.DB, 'BusinessProfile', actual.id as string, 'UPDATE', c.get('usuario').userId, { logoUrl: url });
  return c.json(await perfil(c.env.DB), 201);
});

rutasAjustes.get('/integrations-status', soloAdmin, (c) => c.json({ whatsapp: true }));

/** En la nube no hay red local: el celular entra por la misma direccion que la PC. */
rutasAjustes.get('/red-local', soloAdmin, (c) => c.json({ url: null, certUrl: null }));
