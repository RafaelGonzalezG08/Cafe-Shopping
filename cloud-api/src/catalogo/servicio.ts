import type { Env } from '../tipos';
import { claveDeUrl } from '../comun/archivos';
import { guardarEstado, leerEstado } from '../comun/estado';
import { generarHtml, type CategoriaCatalogo, type ProductoCatalogo } from './plantilla';

// Puerto de backend/src/catalogo/catalogo.service.ts.
//
// Diferencia con la PC: alla se copiaban todas las fotos a una carpeta y se
// subian a Cloudflare Pages. Aqui eso no entra en el presupuesto de CPU (son
// cientos de fotos que habria que leer y hashear), asi que la pagina carga
// las fotos directo de la API (GET /catalogo/fotos/..., publica) y a Pages se
// sube SOLO el index.html.
//
// Lo que se publica y lo que no, igual que en la PC: solo piezas activas, con
// existencia, foto y precio; nunca el costo, clientes, ventas ni deudas.

const MATERIAL_LABEL: Record<string, string> = {
  PLATA: 'Plata',
  ORO: 'Oro',
  GOLDFILLED: 'Gold filled',
  ACERO: 'Acero',
  OTRO: 'Otro',
};

export const CLAVE_HUELLA_PUBLICADA = 'catalogo.huella_publicada';
export const CLAVE_ENTRADA = 'catalogo.huella_entrada';
export const CLAVE_ORIGEN_API = 'api.origen_publico';

export interface ResultadoGenerar {
  ok: boolean;
  productos?: number;
  excluidasSinFoto?: number;
  excluidasSinPrecio?: number;
  error?: string;
  cloudflare?: 'sin-configurar' | 'sin-cambios' | 'publicado' | 'error';
  cloudflareUrl?: string;
  cloudflareError?: string;
}

function tallas(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

async function sha256(texto: string, largo = 64): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto));
  return [...new Uint8Array(d)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, largo);
}

/** URL publica de una foto guardada como "/uploads/products/x.webp". */
const fotoPublica = (origen: string, url: string | null) =>
  !url ? null : /^https?:\/\//i.test(url) && !url.includes('/uploads/') ? url : `${origen}/catalogo/fotos/${claveDeUrl(url)}`;

/**
 * Huella barata de todo lo que entra al catalogo (sin armar el HTML): el cron
 * la compara cada 3 minutos y solo regenera si algo cambio. Las ventas mueven
 * products.updated_at (stock), asi que tambien cuentan.
 *
 * Tambien entra el codigo de la plantilla: al publicar un diseño nuevo del
 * catalogo los datos no cambian, y sin esto la pagina en linea se quedaba con
 * el diseño viejo hasta la proxima venta o hasta tocar "Generar catalogo".
 */
const fuentePlantilla = generarHtml.toString();

export async function huellaEntrada(db: D1Database): Promise<string> {
  const r = await db
    .prepare(
      `SELECT (SELECT COUNT(*) || ':' || COALESCE(MAX(updated_at), 0) FROM products) AS p,
              (SELECT COUNT(*) || ':' || COALESCE(GROUP_CONCAT(id || nombre || COALESCE(portada_url, '')), '') FROM categories) AS c,
              (SELECT COALESCE(MAX(updated_at), 0) FROM business_profile) AS n`,
    )
    .first<{ p: string; c: string; n: number }>();
  return sha256(`${r?.p}|${r?.c}|${r?.n}|${await sha256(fuentePlantilla, 16)}`);
}

export async function generarCatalogo(env: Env, origen: string, forzar = false): Promise<ResultadoGenerar> {
  const db = env.DB;
  const perfil = await db.prepare(`SELECT * FROM business_profile LIMIT 1`).first<Record<string, string | null>>();
  if (!perfil?.telefono_whatsapp?.trim()) {
    return {
      ok: false,
      error:
        'Falta el telefono de WhatsApp para pedidos. Ponlo en Configuracion > Datos del negocio ' +
        'antes de publicar: sin el, los clientes no tendrian como enviarte el pedido.',
    };
  }

  // Columnas elegidas una a una: el costo NUNCA puede salir publicado por descuido.
  const { results } = await db
    .prepare(
      `SELECT p.sku, p.nombre, p.precio_unitario, p.image_url, p.material, p.tallas, c.nombre AS categoria
       FROM products p LEFT JOIN categories c ON c.id = p.categoria_id
       WHERE p.activo = 1 AND p.stock > 0 ORDER BY p.nombre ASC`,
    )
    .all<{ sku: string; nombre: string; precio_unitario: number; image_url: string | null; material: string; tallas: string | null; categoria: string | null }>();

  const sinPrecio = results.filter((p) => !(p.precio_unitario > 0));
  const conPrecio = results.filter((p) => p.precio_unitario > 0);
  const sinFoto = conPrecio.filter((p) => !p.image_url);
  const listos = conPrecio.filter((p) => p.image_url);
  if (listos.length === 0) {
    return {
      ok: false,
      error:
        `Ninguna pieza esta lista para publicar. Del inventario activo con existencia, ` +
        `${sinFoto.length} no tienen foto y ${sinPrecio.length} no tienen precio. ` +
        `El catalogo necesita al menos una pieza con foto y precio.`,
    };
  }

  const productos: ProductoCatalogo[] = listos.map((p) => ({
    sku: p.sku,
    nombre: p.nombre,
    precio: p.precio_unitario,
    imagen: fotoPublica(origen, p.image_url),
    material: MATERIAL_LABEL[p.material] ?? MATERIAL_LABEL.OTRO,
    categoria: p.categoria,
    tallas: tallas(p.tallas),
  }));
  // Tarjetas "Compra por categoria": solo las que tienen piezas publicadas,
  // de la que mas piezas tiene a la que menos. Sin portada propia, se usa la
  // foto de su primera pieza (nunca un cuadro vacio).
  const { results: cats } = await db
    .prepare(`SELECT nombre, portada_url FROM categories`)
    .all<{ nombre: string; portada_url: string | null }>();
  const categorias: CategoriaCatalogo[] = cats
    .map((cat) => {
      const suyas = productos.filter((p) => p.categoria === cat.nombre);
      return {
        nombre: cat.nombre,
        portada: fotoPublica(origen, cat.portada_url) ?? suyas.find((p) => p.imagen)?.imagen ?? null,
        cantidad: suyas.length,
      };
    })
    .filter((cat) => cat.cantidad > 0)
    .sort((a, b) => b.cantidad - a.cantidad || a.nombre.localeCompare(b.nombre, 'es'));

  const generado = new Date().toLocaleDateString('es-DO', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'America/Santo_Domingo' });
  const html = generarHtml({
    negocio: perfil.nombre ?? 'Cafe Shopping',
    descripcion: perfil.descripcion_web ?? '',
    direccion: perfil.direccion ?? '',
    telefonoWhatsapp: perfil.telefono_whatsapp,
    logo: fotoPublica(origen, perfil.logo_url),
    productos,
    categorias,
    generado,
    relevoUrl: perfil.relevo_pedidos_url?.trim() || undefined,
  });

  const resultado: ResultadoGenerar = { ok: true, productos: productos.length, excluidasSinFoto: sinFoto.length, excluidasSinPrecio: sinPrecio.length };
  const token = perfil.cloudflare_api_token?.trim();
  const cuenta = perfil.cloudflare_account_id?.trim();
  const proyecto = perfil.cloudflare_pages_project?.trim();
  if (!token || !cuenta || !proyecto) {
    resultado.cloudflare = 'sin-configurar';
    return resultado;
  }
  // La fecha "generado" cambia cada dia; se excluye de la huella para no republicar solo por eso.
  const huella = await sha256(html.split(generado).join(''));
  if (!forzar && huella === (await leerEstado(db, CLAVE_HUELLA_PUBLICADA))) {
    resultado.cloudflare = 'sin-cambios';
    return resultado;
  }
  const pub = await publicarEnPages(html, token, cuenta, proyecto);
  if (pub.ok) {
    await guardarEstado(db, CLAVE_HUELLA_PUBLICADA, huella);
    resultado.cloudflare = 'publicado';
    resultado.cloudflareUrl = pub.url;
  } else {
    resultado.cloudflare = 'error';
    resultado.cloudflareError = pub.error;
  }
  return resultado;
}

/**
 * Direct upload de Cloudflare Pages con un solo archivo (index.html). Mismos
 * pasos que en la PC: token de subida, revisar faltantes, subir, confirmar
 * hashes y crear el despliegue.
 *
 * El hash del archivo: wrangler usa blake3(base64 + extension) truncado a 32;
 * aqui se usa sha256 truncado a 32 (WebCrypto, sin dependencias). Pages solo
 * lo usa como llave del archivo, asi que basta con que sea estable.
 */
export async function publicarEnPages(html: string, apiToken: string, cuenta: string, proyecto: string) {
  const base = 'https://api.cloudflare.com/client/v4';
  const deCuenta = { Authorization: `Bearer ${apiToken}` };
  const leerError = async (r: Response) => {
    try {
      const b = (await r.json()) as { errors?: { message?: string }[] };
      return b.errors?.[0]?.message || `respondio ${r.status}`;
    } catch {
      return `respondio ${r.status}`;
    }
  };
  try {
    const bytes = new TextEncoder().encode(html);
    let binario = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binario += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    const base64 = btoa(binario);
    const hash = await sha256(base64 + 'html', 32);
    const proyectoUrl = `${base}/accounts/${encodeURIComponent(cuenta)}/pages/projects/${encodeURIComponent(proyecto)}`;

    const rJwt = await fetch(`${proyectoUrl}/upload-token`, { headers: deCuenta, signal: AbortSignal.timeout(30_000) });
    if (!rJwt.ok) {
      if (rJwt.status === 401 || rJwt.status === 403) return { ok: false, error: 'El token de Cloudflare no es valido o no tiene permiso sobre Pages.' };
      if (rJwt.status === 404) return { ok: false, error: 'No se encontro ese proyecto de Cloudflare Pages (revisa el nombre y el Account ID).' };
      return { ok: false, error: `Cloudflare no dio el token de subida (${await leerError(rJwt)}).` };
    }
    const jwt = ((await rJwt.json()) as { result?: { jwt?: string } }).result?.jwt;
    if (!jwt) return { ok: false, error: 'Cloudflare no devolvio un token de subida valido.' };
    const deSubida = { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' };

    const rFaltan = await fetch(`${base}/pages/assets/check-missing`, {
      method: 'POST',
      headers: deSubida,
      body: JSON.stringify({ hashes: [hash] }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!rFaltan.ok) return { ok: false, error: `Cloudflare no pudo revisar los archivos (${await leerError(rFaltan)}).` };
    const faltan = ((await rFaltan.json()) as { result?: string[] }).result ?? [];
    if (faltan.includes(hash)) {
      const rSubida = await fetch(`${base}/pages/assets/upload`, {
        method: 'POST',
        headers: deSubida,
        body: JSON.stringify([{ key: hash, value: base64, metadata: { contentType: 'text/html; charset=utf-8' }, base64: true }]),
        signal: AbortSignal.timeout(60_000),
      });
      if (!rSubida.ok) return { ok: false, error: `Cloudflare no acepto los archivos (${await leerError(rSubida)}).` };
    }
    await fetch(`${base}/pages/assets/upsert-hashes`, {
      method: 'POST',
      headers: deSubida,
      body: JSON.stringify({ hashes: [hash] }),
      signal: AbortSignal.timeout(30_000),
    }).catch(() => undefined);

    const form = new FormData();
    form.append('manifest', JSON.stringify({ '/index.html': hash }));
    const rDeploy = await fetch(`${proyectoUrl}/deployments`, { method: 'POST', headers: deCuenta, body: form, signal: AbortSignal.timeout(60_000) });
    if (!rDeploy.ok) return { ok: false, error: `Cloudflare no acepto el despliegue (${await leerError(rDeploy)}).` };
    const b = (await rDeploy.json()) as { result?: { url?: string; aliases?: string[] } };
    return { ok: true, url: b.result?.url || b.result?.aliases?.[0] || `https://${proyecto}.pages.dev` };
  } catch (e) {
    return { ok: false, error: `No se pudo contactar a Cloudflare (${e instanceof Error ? e.message : String(e)}).` };
  }
}

/**
 * Lo corre el cron cada 3 minutos: si algo del catalogo cambio desde la
 * ultima vez, lo regenera y publica (si hay Cloudflare configurado). Usa la
 * direccion publica de la API que se guardo la ultima vez que alguien uso la app.
 */
export async function regenerarSiCambio(env: Env): Promise<ResultadoGenerar | null> {
  const origen = await leerEstado(env.DB, CLAVE_ORIGEN_API);
  if (!origen) return null;
  const entrada = await huellaEntrada(env.DB);
  if (entrada === (await leerEstado(env.DB, CLAVE_ENTRADA))) return null;
  const r = await generarCatalogo(env, origen);
  // Solo se da por visto si quedo publicado (o no hay nada que publicar):
  // si Cloudflare fallo, el proximo ciclo lo reintenta.
  if (r.cloudflare !== 'error') await guardarEstado(env.DB, CLAVE_ENTRADA, entrada);
  return r;
}
