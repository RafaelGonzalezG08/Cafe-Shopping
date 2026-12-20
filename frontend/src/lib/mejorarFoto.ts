import { api } from './api';

/**
 * "Mejorar foto" de un producto, en dos partes:
 *
 * 1) La nube le quita el fondo (servicio de imagenes de Cloudflare, gratis
 *    hasta 5.000 al mes; ver cloud-api -> /products/foto-sin-fondo). Devuelve
 *    la pieza sola, en PNG transparente.
 * 2) Este dispositivo arma la foto de estudio: fondo suave, sombra que sigue
 *    la forma de la pieza y luz corregida. Se hace aqui (canvas) para no
 *    gastar mas transformaciones y poder cambiar de fondo al instante.
 *
 * La pieza NUNCA se redibuja: solo se recorta y se le ajustan brillo y
 * contraste. Con joyas eso importa: una IA que "inventa" la foto puede
 * cambiar piedras o formas y el cliente recibiria otra cosa.
 */

export type FondoEstudio = 'blanco' | 'rosa' | 'gris';

/** Centro y borde del degradado de cada fondo (luz de estudio: mas clara al centro). */
export const FONDOS: Record<FondoEstudio, { nombre: string; centro: string; borde: string }> = {
  blanco: { nombre: 'Blanco', centro: '#ffffff', borde: '#ece8e6' },
  rosa: { nombre: 'Rosa', centro: '#fdf4f5', borde: '#efd6db' },
  gris: { nombre: 'Gris', centro: '#f6f6f7', borde: '#d9d9dd' },
};

const LADO = 1200;
/** Cuanto del lienzo ocupa la pieza (el resto es aire, como en una foto de catalogo). */
const OCUPA = 0.76;

/** Pide a la nube la pieza sin fondo. */
export async function quitarFondo(foto: Blob): Promise<Blob> {
  const form = new FormData();
  form.append('imagen', foto, 'foto');
  const r = await api.post<Blob>('/products/foto-sin-fondo', form, { responseType: 'blob', skipErrorToast: true });
  return r.data;
}

/** Mensaje legible de un error de quitarFondo (con responseType blob, el JSON del error llega como Blob). */
export async function mensajeError(error: unknown): Promise<string> {
  const datos = (error as { response?: { data?: unknown } })?.response?.data;
  if (datos instanceof Blob) {
    try {
      const json = JSON.parse(await datos.text());
      if (json?.message) return Array.isArray(json.message) ? json.message.join(' ') : String(json.message);
    } catch {
      // no era JSON
    }
  }
  if (!(error as { response?: unknown })?.response) return 'No hay conexion con la nube. Intenta de nuevo.';
  return 'No se pudo mejorar la foto.';
}

/** Recorta la pieza a su contorno (sin el aire transparente alrededor). */
function recortarAPieza(bmp: ImageBitmap): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = bmp.width;
  c.height = bmp.height;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0);
  const { data } = ctx.getImageData(0, 0, c.width, c.height);
  let x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
  for (let y = 0; y < c.height; y++) {
    for (let x = 0; x < c.width; x++) {
      if (data[(y * c.width + x) * 4 + 3] > 12) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) throw new Error('No se encontro la pieza en la foto.');
  const r = document.createElement('canvas');
  r.width = x1 - x0 + 1;
  r.height = y1 - y0 + 1;
  r.getContext('2d')!.drawImage(c, x0, y0, r.width, r.height, 0, 0, r.width, r.height);
  return r;
}

/**
 * Luz: estira los niveles de la pieza (sus tonos mas oscuros y mas claros,
 * ignorando el 1% de los extremos) y sube un poco el color. Es lo que hace
 * "Auto" en un editor de fotos: no inventa nada, solo reparte mejor la luz.
 */
function corregirLuz(pieza: HTMLCanvasElement) {
  const ctx = pieza.getContext('2d', { willReadFrequently: true })!;
  const img = ctx.getImageData(0, 0, pieza.width, pieza.height);
  const d = img.data;
  const hist = new Uint32Array(256);
  let total = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 128) continue;
    hist[Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2])]++;
    total++;
  }
  if (total === 0) return;
  const percentil = (p: number) => {
    let acum = 0;
    for (let v = 0; v < 256; v++) {
      acum += hist[v];
      if (acum >= total * p) return v;
    }
    return 255;
  };
  const bajo = percentil(0.01);
  const alto = percentil(0.99);
  // Si la foto ya tiene buen rango, apenas se toca (evita "quemar" el metal).
  const rango = Math.max(alto - bajo, 1);
  const escala = Math.min(255 / rango, 1.6);
  const saturacion = 1.08;
  const ajustar = (v: number) => Math.max(0, Math.min(255, (v - bajo) * escala));
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue;
    let r = ajustar(d[i]);
    let g = ajustar(d[i + 1]);
    let b = ajustar(d[i + 2]);
    const gris = 0.299 * r + 0.587 * g + 0.114 * b;
    r = gris + (r - gris) * saturacion;
    g = gris + (g - gris) * saturacion;
    b = gris + (b - gris) * saturacion;
    d[i] = Math.max(0, Math.min(255, r));
    d[i + 1] = Math.max(0, Math.min(255, g));
    d[i + 2] = Math.max(0, Math.min(255, b));
  }
  ctx.putImageData(img, 0, 0);
}

/** Pieza ya recortada y con la luz corregida, lista para ponerle cualquier fondo. */
export async function prepararPieza(sinFondo: Blob): Promise<HTMLCanvasElement> {
  const bmp = await createImageBitmap(sinFondo);
  try {
    const pieza = recortarAPieza(bmp);
    corregirLuz(pieza);
    return pieza;
  } finally {
    bmp.close();
  }
}

/** Foto final de estudio, cuadrada (igual que las demas fotos de productos), en WebP. */
export async function componerEstudio(pieza: HTMLCanvasElement, fondo: FondoEstudio): Promise<File> {
  const lienzo = document.createElement('canvas');
  lienzo.width = LADO;
  lienzo.height = LADO;
  const ctx = lienzo.getContext('2d')!;
  const { centro, borde } = FONDOS[fondo];
  const degradado = ctx.createRadialGradient(LADO / 2, LADO * 0.42, LADO * 0.05, LADO / 2, LADO / 2, LADO * 0.75);
  degradado.addColorStop(0, centro);
  degradado.addColorStop(1, borde);
  ctx.fillStyle = degradado;
  ctx.fillRect(0, 0, LADO, LADO);

  const escala = Math.min((LADO * OCUPA) / pieza.width, (LADO * OCUPA) / pieza.height);
  const ancho = pieza.width * escala;
  const alto = pieza.height * escala;
  const x = (LADO - ancho) / 2;
  const y = (LADO - alto) / 2 - LADO * 0.02;
  ctx.imageSmoothingQuality = 'high';
  // Sombra suave que sigue la forma de la pieza, cayendo hacia abajo (luz cenital).
  ctx.save();
  ctx.shadowColor = 'rgba(40, 24, 28, 0.22)';
  ctx.shadowBlur = LADO * 0.035;
  ctx.shadowOffsetY = LADO * 0.018;
  ctx.drawImage(pieza, x, y, ancho, alto);
  ctx.restore();

  const blob = await new Promise<Blob | null>((ok) => lienzo.toBlob(ok, 'image/webp', 0.92));
  if (blob && blob.type === 'image/webp') return new File([blob], 'foto-estudio.webp', { type: 'image/webp' });
  // Safari viejo no hace WebP: JPEG sirve igual (el fondo es opaco).
  const jpg = await new Promise<Blob | null>((ok) => lienzo.toBlob(ok, 'image/jpeg', 0.92));
  if (!jpg) throw new Error('No se pudo armar la foto.');
  return new File([jpg], 'foto-estudio.jpg', { type: 'image/jpeg' });
}
