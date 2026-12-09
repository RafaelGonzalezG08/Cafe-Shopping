import { Hono } from 'hono';
import type { AppEnv, Env } from '../tipos';
import { EstadoFactura, MetodoPago } from '../enums';
import { conflicto, errorDatos, noEncontrado } from '../errores';
import { ahora, fila } from '../db';
import { requiereSesion } from '../auth/middleware';
import { claveDeUrl, MAX_IMAGEN_BYTES, subirArchivo } from '../comun/archivos';
import { obtenerVenta } from '../ventas/servicio';
import { renderInvoiceHtml } from './plantilla';

// Puerto de backend/src/invoices. El servidor nunca dibuja: arma el HTML, el
// dispositivo lo dibuja (frontend/src/lib/facturaImagen.ts) y sube el PNG.
export const rutasFacturas = new Hono<AppEnv>();
rutasFacturas.use('*', requiereSesion);

const FECHAS_FACTURA = { fechas: ['createdAt', 'updatedAt', 'sentWhatsappAt', 'whatsappProximoIntento'] };

async function huella(html: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(html));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const FIRMA_PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const esPng = (b: Uint8Array) => b.length > 8 && FIRMA_PNG.every((x, i) => b[i] === x);

export async function perfilNegocio(db: D1Database) {
  const p = await db.prepare(`SELECT nombre, logo_url, direccion, identif_fiscal FROM business_profile LIMIT 1`).first<Record<string, string | null>>();
  return {
    nombre: p?.nombre ?? 'Cafe Shopping',
    logoUrl: p?.logo_url ?? null,
    direccion: p?.direccion ?? null,
    identifFiscal: p?.identif_fiscal ?? null,
  };
}

/**
 * El logo va incrustado en base64: el dispositivo dibuja la factura en un
 * iframe aislado (sin token para pedir /uploads), asi que una ruta relativa
 * no cargaria. Si no se puede leer, la factura sale igual, sin logo.
 */
async function logoIncrustado(env: Env, logoUrl: string | null): Promise<string | null> {
  if (!logoUrl) return null;
  if (/^https?:\/\//i.test(logoUrl) && !logoUrl.includes('/uploads/')) return logoUrl;
  const objeto = await env.ARCHIVOS.get(claveDeUrl(logoUrl));
  if (!objeto) return null;
  const bytes = new Uint8Array(await objeto.arrayBuffer());
  let binario = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binario += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const tipo = objeto.httpMetadata?.contentType ?? 'image/png';
  return `data:${tipo};base64,${btoa(binario)}`;
}

async function armarHtml(env: Env, saleId: string) {
  const venta = await obtenerVenta(env.DB, saleId);
  const factura = venta.invoice as { numero: string } | null;
  if (!factura) throw noEncontrado('La venta no tiene una factura asociada.');
  const negocio = await perfilNegocio(env.DB);
  const html = renderInvoiceHtml(venta as never, factura.numero, { ...negocio, logoUrl: await logoIncrustado(env, negocio.logoUrl) });
  return { html, numero: factura.numero, venta };
}

/**
 * Envio por WhatsApp desde la nube: siempre "directo". El agente de
 * AutoHotkey vive en la PC y la nube no lo alcanza; el dispositivo que pide
 * el envio lo manda el mismo (Web Share con el PNG en el celular, wa.me en
 * la PC). Misma respuesta que ya usaba el backend para el celular.
 */
export function envioDirecto(mensaje: string, imagenUrl: string, telefono: string) {
  return { modo: 'directo' as const, mensaje, imagenUrl, telefono };
}

/** El envio necesita la imagen ya dibujada (el frontend la asegura antes de pedirlo). */
export function exigirImagen(factura: { pngUrl?: string | null; numero: string } | null) {
  if (!factura?.pngUrl) {
    throw errorDatos('La factura todavia no tiene su imagen. Abrela desde Ventas para que se genere y vuelve a intentarlo.');
  }
  return factura as { pngUrl: string; numero: string };
}

/** Venta con cliente y factura para un envio. */
export async function datosEnvio(db: D1Database, saleId: string, sinTelefono: string) {
  const v = await db
    .prepare(
      `SELECT s.metodo_pago, s.total, c.nombre AS cliente, c.telefono, i.numero, i.png_url
       FROM sales s LEFT JOIN clients c ON c.id = s.client_id LEFT JOIN invoices i ON i.sale_id = s.id WHERE s.id = ?1`,
    )
    .bind(saleId)
    .first<{ metodo_pago: string; total: number; cliente: string | null; telefono: string | null; numero: string | null; png_url: string | null }>();
  if (!v) throw noEncontrado('Venta no encontrada.');
  if (!v.telefono) throw errorDatos(sinTelefono);
  const factura = exigirImagen(v.numero ? { numero: v.numero, pngUrl: v.png_url } : null);
  return { ...v, cliente: v.cliente!, telefono: v.telefono, factura };
}

rutasFacturas.get('/integrations-status', (c) => c.json({ whatsapp: true }));

rutasFacturas.get('/venta/:saleId/html', async (c) => {
  const { html, numero } = await armarHtml(c.env, c.req.param('saleId'));
  return c.json({ numero, html, huella: await huella(html) });
});

rutasFacturas.post('/venta/:saleId/imagen', async (c) => {
  const saleId = c.req.param('saleId');
  const form = await c.req.parseBody();
  const imagen = form.imagen;
  if (!(imagen instanceof File)) throw errorDatos('No se recibio la imagen de la factura.');
  if (typeof form.huella !== 'string' || !form.huella) throw errorDatos('Falta la huella de la factura.');
  if (imagen.size > MAX_IMAGEN_BYTES) throw errorDatos('La imagen de la factura es demasiado grande.');
  const bytes = new Uint8Array(await imagen.arrayBuffer());
  if (!esPng(bytes)) throw errorDatos('La imagen de la factura debe ser un PNG.');

  const { html, numero } = await armarHtml(c.env, saleId);
  if ((await huella(html)) !== form.huella) {
    throw conflicto('La venta cambio mientras se dibujaba la factura. Se va a dibujar de nuevo.');
  }
  // El nombre es invoices/<numero>.png a proposito: en WebP WhatsApp la trataria como sticker.
  const url = await subirArchivo(c.env, `invoices/${numero}.png`, bytes, 'image/png');
  // El ?v= evita que se muestre la imagen anterior (mismo nombre) tras redibujarla.
  await c.env.DB.prepare(
    `UPDATE invoices SET png_url = ?1, pdf_url = NULL, estado = ?2, ultimo_error = NULL, updated_at = ?3 WHERE sale_id = ?4`,
  )
    .bind(`${url}?v=${Date.now()}`, EstadoFactura.GENERADA, ahora(), saleId)
    .run();
  return c.json(fila(await c.env.DB.prepare(`SELECT * FROM invoices WHERE sale_id = ?1`).bind(saleId).first(), FECHAS_FACTURA), 201);
});

rutasFacturas.get('/:id/download', async (c) => {
  const f = await c.env.DB.prepare(`SELECT png_url, pdf_url FROM invoices WHERE id = ?1`).bind(c.req.param('id')).first<{ png_url: string | null; pdf_url: string | null }>();
  if (!f) throw noEncontrado('Factura no encontrada.');
  const url = c.req.query('format') === 'pdf' ? f.pdf_url : f.png_url;
  if (!url) throw noEncontrado('La factura aun no ha sido generada en ese formato. Genera la venta primero.');
  return c.redirect(url);
});

/** Mensaje de "usted": al contado breve y agradecido; a credito con el monto. */
export async function mensajeVenta(db: D1Database, saleId: string) {
  const v = await datosEnvio(db, saleId, 'La venta no tiene un cliente con telefono asociado.');
  const negocio = await perfilNegocio(db);
  const firma = `${negocio.nombre}\n_un placer al comprar_`;
  const mensaje =
    v.metodo_pago === MetodoPago.CREDITO
      ? `Hola ${v.cliente}, gracias por su compra en ${negocio.nombre}. Adjuntamos su factura ${v.factura.numero} por un total de ${Number(v.total).toFixed(2)}.`
      : `¡Hola ${v.cliente}! Gracias por su compra. Aquí tiene su factura ${v.factura.numero}.\n\n${firma}`;
  return envioDirecto(mensaje, v.factura.pngUrl, v.telefono);
}
