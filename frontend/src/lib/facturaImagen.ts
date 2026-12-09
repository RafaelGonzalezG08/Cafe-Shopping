import { toBlob } from 'html-to-image';
import { invoicesApi } from '../api/invoices.api';
import { salesApi } from '../api/sales.api';
import type { Invoice } from '../types';

// Si dos partes de la pantalla piden la misma factura a la vez (el detalle y
// el boton de WhatsApp), se dibuja una sola vez y ambas esperan la misma.
const enCurso = new Map<string, Promise<Invoice>>();

/**
 * Dibuja y sube la imagen de la factura de una venta. Si el backend responde
 * 409 es que la venta cambio mientras se dibujaba (un abono, una correccion):
 * se vuelve a dibujar con los datos nuevos, una vez.
 */
export function generarImagenFactura(saleId: string): Promise<Invoice> {
  const existente = enCurso.get(saleId);
  if (existente) return existente;

  const trabajo = (async () => {
    for (let intento = 0; ; intento++) {
      const { html, huella } = await invoicesApi.html(saleId);
      const png = await dibujarFacturaPng(html);
      try {
        return await invoicesApi.subirImagen(saleId, png, huella);
      } catch (error: any) {
        if (error?.response?.status !== 409 || intento >= 1) throw error;
      }
    }
  })().finally(() => enCurso.delete(saleId));

  enCurso.set(saleId, trabajo);
  return trabajo;
}

/**
 * Devuelve la factura con imagen, dibujandola solo si todavia no la tiene.
 * Consulta la venta al momento (no confia en la copia que tenga la pantalla):
 * un abono hecho desde otro dispositivo pudo haber invalidado la imagen.
 */
export async function asegurarImagenFactura(saleId: string): Promise<Invoice> {
  const { invoice } = await salesApi.get(saleId);
  if (invoice?.pngUrl) return invoice;
  return generarImagenFactura(saleId);
}

/** Mismo ancho y aumento que usaba el render de Electron (ver git: nativo.js -> renderizarParaBackend). */
const ANCHO = 420;
const AUMENTO = 3;

/**
 * Dibuja el HTML de una factura como PNG en el propio dispositivo (PC o
 * celular), sin depender de la app de escritorio. El HTML lo arma el
 * backend con su plantilla (invoice.template.ts): aqui solo se pinta.
 *
 * Se carga en un iframe aparte para que los estilos de la app (Tailwind) no
 * se mezclen con los de la factura, y se captura a 3x para que el texto se
 * vea nitido al ampliarla en WhatsApp.
 */
export async function dibujarFacturaPng(html: string): Promise<Blob> {
  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.tabIndex = -1;
  // Fuera de la vista pero con tamaño real: con display:none no hay layout.
  Object.assign(iframe.style, {
    position: 'fixed',
    left: '-10000px',
    top: '0',
    width: `${ANCHO}px`,
    height: '2000px',
    border: '0',
    visibility: 'hidden',
  });

  try {
    await new Promise<void>((resolve, reject) => {
      iframe.onload = () => resolve();
      iframe.onerror = () => reject(new Error('No se pudo cargar la factura para dibujarla.'));
      iframe.srcdoc = html;
      document.body.appendChild(iframe);
    });

    const doc = iframe.contentDocument;
    if (!doc) throw new Error('No se pudo preparar la factura para dibujarla.');
    // Las imagenes (logo) y fuentes tienen que estar listas antes de capturar.
    await doc.fonts?.ready;
    await Promise.all(
      [...doc.images].map((img) =>
        img.complete
          ? null
          : new Promise((r) => {
              img.addEventListener('load', r, { once: true });
              img.addEventListener('error', r, { once: true });
            }),
      ),
    );

    const ticket = doc.querySelector<HTMLElement>('.ticket') ?? doc.body;
    const alto = Math.ceil(ticket.getBoundingClientRect().bottom);
    const fondo = iframe.contentWindow?.getComputedStyle(doc.body).backgroundColor || '#ffffff';

    const blob = await toBlob(doc.body, {
      width: ANCHO,
      height: alto,
      pixelRatio: AUMENTO,
      backgroundColor: fondo,
      cacheBust: false,
    });
    if (!blob) throw new Error('No se pudo dibujar la imagen de la factura.');
    return blob;
  } finally {
    iframe.remove();
  }
}
