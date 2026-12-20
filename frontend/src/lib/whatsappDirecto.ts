import toast from 'react-hot-toast';
import { apiUrl, urlConToken } from './api';

/**
 * Lo que devuelve el backend cuando "Enviar por WhatsApp" (o el recordatorio
 * de deuda) NO viene de la propia PC (ver backend/src/common/network.util.ts
 * -> esConexionLocal): en vez de encolar para el agente de AutoHotkey (que
 * pega el mensaje en el WhatsApp Desktop de la PC, no tiene sentido si quien
 * pidio el envio esta en su celular), el backend arma el mensaje y la imagen
 * y le toca al propio navegador mandarlo.
 */
export interface EnvioWhatsappDirecto {
  modo: 'directo';
  mensaje: string;
  imagenUrl: string;
  telefono: string;
}

export function esEnvioDirecto(resultado: unknown): resultado is EnvioWhatsappDirecto {
  return Boolean(resultado) && typeof resultado === 'object' && (resultado as any).modo === 'directo';
}

/**
 * true si el navegador puede compartir un archivo (imagen) via la hoja de
 * compartir nativa del sistema (navigator.share). No hace falta red para
 * comprobarlo: un File vacio del tipo correcto alcanza para que
 * canShare({files}) responda si ese tipo de contenido es compartible aqui.
 */
export function tieneSoporteCompartirArchivos(): boolean {
  try {
    const nav = navigator as Navigator & {
      share?: (data: ShareData) => Promise<void>;
      canShare?: (data: ShareData) => boolean;
    };
    if (typeof nav.share !== 'function' || typeof nav.canShare !== 'function') return false;
    const archivoDePrueba = new File([], 'factura.png', { type: 'image/png' });
    return nav.canShare({ files: [archivoDePrueba] });
  } catch {
    return false;
  }
}

/**
 * Llamar SINCRONICAMENTE dentro del onClick, antes de cualquier `await`.
 *
 * Si el navegador no puede compartir archivos, vamos a terminar necesitando
 * abrir wa.me (solo texto) despues de esperar la respuesta del backend --
 * eso ya queda fuera del gesto de click original, y Safari/Chrome en el
 * celular lo tratarian como una ventana emergente no pedida y la bloquean
 * (mismo problema que ya resuelve el catalogo web, ver
 * backend/src/catalogo/plantilla.ts). Por eso la pestaña se abre en blanco
 * YA, dentro del click, y despues solo se le cambia la direccion.
 *
 * Cuando si hay soporte para compartir archivos no hace falta nada de esto:
 * navigator.share no abre una pestaña, asi que no hay bloqueo de popups que
 * evitar.
 */
export function abrirPestanaRespaldoSiHaceFalta(): Window | null {
  // En la app de escritorio no hay pestañas: un window.open aqui era una
  // ventana de Electron en blanco. Ahi WhatsApp lo abre la propia app.
  if (puenteEscritorio() || tieneSoporteCompartirArchivos()) return null;
  return window.open('about:blank', '_blank');
}

/**
 * Manda el WhatsApp desde el propio celular: intenta compartir la imagen +
 * el texto via la hoja nativa (el usuario elige WhatsApp y el contacto ahi
 * mismo, el navegador no puede elegirlo por el). Si el navegador no soporta
 * compartir archivos, o algo falla al bajar la imagen, cae al link de solo
 * texto de toda la vida (wa.me) -- ya con el numero correcto precargado,
 * aunque sin la imagen adjunta (una pagina web no puede meterle un archivo a
 * WhatsApp por un link, esa parte requeriria abrir la app nativa).
 */
export async function enviarWhatsappDesdeCelular(
  resultado: EnvioWhatsappDirecto,
  pestanaRespaldo: Window | null,
): Promise<void> {
  const telefono = resultado.telefono.replace(/[^0-9]/g, '');
  const linkSoloTexto = `https://wa.me/${telefono}?text=${encodeURIComponent(resultado.mensaje)}`;

  const escritorio = puenteEscritorio();
  if (escritorio) {
    const abrirAMano = async () => {
      const copiada = await copiarImagenAlPortapapeles(resultado.imagenUrl);
      const enlaceApp = `whatsapp://send?phone=${telefono}&text=${encodeURIComponent(resultado.mensaje)}`;
      const abierto = await escritorio.abrirWhatsapp({ app: enlaceApp, web: linkSoloTexto }).catch(() => false);
      if (!abierto) toast.error('No se pudo abrir WhatsApp en esta PC.');
      else if (copiada) {
        toast.success('La imagen de la factura quedo copiada: pegala en el chat de WhatsApp con Ctrl+V.', { duration: 8000 });
      }
    };

    // Lo normal: el agente de AutoHotkey de esta PC la manda solo, como cuando
    // el backend era la PC. No se espera aqui (tarda hasta unos minutos):
    // el boton queda libre y el resultado llega como aviso.
    if (escritorio.enviarPorAgente) {
      const agente = escritorio.enviarPorAgente;
      void (async () => {
        const aviso = toast.loading('Enviando la factura por WhatsApp...');
        let r: { ok: boolean; error?: string };
        try {
          const url = urlConToken(resultado.imagenUrl.startsWith('http') ? resultado.imagenUrl : apiUrl(resultado.imagenUrl));
          const respuesta = await fetch(url);
          if (!respuesta.ok) throw new Error(`la imagen respondio ${respuesta.status}`);
          const png = new Uint8Array(await respuesta.arrayBuffer());
          const numero = decodeURIComponent(resultado.imagenUrl.split('?')[0].split('/').pop() ?? '').replace(/\.png$/i, '');
          r = await agente({ telefono: resultado.telefono, mensaje: resultado.mensaje, numero, png });
        } catch (error) {
          r = { ok: false, error: `No se pudo bajar la factura: ${(error as Error)?.message ?? error}` };
        }
        if (r.ok) {
          toast.success('Factura enviada por WhatsApp.', { id: aviso });
          return;
        }
        // Si el agente falla, que la factura salga igual: se abre el chat a mano.
        toast.error(`${r.error ?? 'El agente de WhatsApp no la pudo enviar.'} Se abre WhatsApp para enviarla a mano.`, {
          id: aviso,
          duration: 10000,
        });
        await abrirAMano();
      })();
      return;
    }

    // Version sin agente conectado: WhatsApp Desktop directo en el chat
    // (whatsapp://), con la imagen copiada para pegarla con Ctrl+V.
    await abrirAMano();
    return;
  }

  if (!pestanaRespaldo) {
    // abrirPestanaRespaldoSiHaceFalta() ya confirmo que hay soporte antes de
    // llamar al backend.
    try {
      const url = urlConToken(
        resultado.imagenUrl.startsWith('http') ? resultado.imagenUrl : apiUrl(resultado.imagenUrl),
      );
      const respuesta = await fetch(url);
      const blob = await respuesta.blob();
      const archivo = new File([blob], 'factura.png', { type: blob.type || 'image/png' });
      const nav = navigator as Navigator & { share: (data: ShareData) => Promise<void> };
      await nav.share({ files: [archivo], text: resultado.mensaje });
      return;
    } catch (error) {
      if ((error as DOMException)?.name === 'AbortError') return; // el usuario cerro la hoja de compartir
      window.open(linkSoloTexto, '_blank');
      return;
    }
  }

  // Sin hoja de compartir (la app de escritorio con la nube, o un navegador
  // de PC): wa.me solo lleva texto, asi que la imagen de la factura se copia
  // al portapapeles para pegarla en el chat con Ctrl+V. Si el portapapeles no
  // deja (permiso, navegador viejo), se manda igual el texto.
  const copiada = await copiarImagenAlPortapapeles(resultado.imagenUrl);
  pestanaRespaldo.location.href = linkSoloTexto;
  if (copiada) {
    toast.success('La imagen de la factura quedo copiada: pegala en el chat de WhatsApp con Ctrl+V.', {
      duration: 8000,
    });
  }
}

/** Puente de la app de escritorio (desktop/preload.js); undefined en el navegador o en versiones viejas. */
interface PuenteEscritorio {
  abrirWhatsapp: (e: { app: string; web: string }) => Promise<boolean>;
  enviarPorAgente?: (e: { telefono: string; mensaje: string; numero: string; png: Uint8Array }) => Promise<{ ok: boolean; error?: string }>;
}
function puenteEscritorio(): PuenteEscritorio | undefined {
  const puente = (window as { cafeShoppingEscritorio?: Partial<PuenteEscritorio> }).cafeShoppingEscritorio;
  return puente?.abrirWhatsapp ? (puente as PuenteEscritorio) : undefined;
}

async function copiarImagenAlPortapapeles(imagenUrl: string): Promise<boolean> {
  try {
    if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) return false;
    const url = urlConToken(imagenUrl.startsWith('http') ? imagenUrl : apiUrl(imagenUrl));
    const blob = await fetch(url).then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))));
    // El portapapeles solo acepta PNG; las facturas ya lo son.
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob.type === 'image/png' ? blob : new Blob([blob], { type: 'image/png' }) })]);
    return true;
  } catch {
    return false;
  }
}
