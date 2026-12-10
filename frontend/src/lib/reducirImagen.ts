/**
 * Reduce las fotos EN EL DISPOSITIVO antes de subirlas, con las mismas reglas
 * que usaba el backend de escritorio (backend/src/common/image.util.ts):
 *
 *  - Producto: recorte cuadrado centrado de hasta 1200x1200, WebP calidad 90.
 *    La interfaz ya las muestra en un recuadro cuadrado con object-cover.
 *  - Logo: cabe en 256x256 sin recortar (un logo recortado pierde diseño).
 *    Los SVG se dejan intactos.
 *
 * Por que aqui: la API en la nube tiene 10 ms de CPU por peticion y no puede
 * redimensionar fotos de varios MB. Con el backend de la PC tambien sirve:
 * sube menos datos por la WiFi y el backend la vuelve a pasar por sharp igual.
 *
 * createImageBitmap con imageOrientation 'from-image' respeta la rotacion
 * EXIF del celular (si no, las fotos salen acostadas). Si algo falla (formato
 * raro, navegador viejo) se sube el archivo original: es preferible una foto
 * pesada a no poder registrar el producto.
 */

const LADO_PRODUCTO = 1200;
const LADO_LOGO = 256;
const CALIDAD = 0.9;

async function aWebp(lienzo: HTMLCanvasElement, nombreBase: string): Promise<File | null> {
  const blob = await new Promise<Blob | null>((ok) => lienzo.toBlob(ok, 'image/webp', CALIDAD));
  // Safari viejo no sabe hacer WebP y devuelve PNG: en ese caso no sirve.
  if (!blob || blob.type !== 'image/webp') return null;
  return new File([blob], `${nombreBase}.webp`, { type: 'image/webp' });
}

const sinExtension = (nombre: string) => nombre.replace(/\.[^.]+$/, '') || 'foto';

export async function reducirFotoProducto(archivo: File): Promise<File> {
  try {
    const bmp = await createImageBitmap(archivo, { imageOrientation: 'from-image' });
    const lado = Math.min(bmp.width, bmp.height);
    const destino = Math.min(LADO_PRODUCTO, lado);
    const lienzo = document.createElement('canvas');
    lienzo.width = destino;
    lienzo.height = destino;
    const ctx = lienzo.getContext('2d');
    if (!ctx) return archivo;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, (bmp.width - lado) / 2, (bmp.height - lado) / 2, lado, lado, 0, 0, destino, destino);
    bmp.close();
    return (await aWebp(lienzo, sinExtension(archivo.name))) ?? archivo;
  } catch {
    return archivo;
  }
}

export async function reducirLogo(archivo: File): Promise<File> {
  if (archivo.type === 'image/svg+xml') return archivo;
  try {
    const bmp = await createImageBitmap(archivo, { imageOrientation: 'from-image' });
    const escala = Math.min(1, LADO_LOGO / Math.max(bmp.width, bmp.height));
    const lienzo = document.createElement('canvas');
    lienzo.width = Math.max(1, Math.round(bmp.width * escala));
    lienzo.height = Math.max(1, Math.round(bmp.height * escala));
    const ctx = lienzo.getContext('2d');
    if (!ctx) return archivo;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, lienzo.width, lienzo.height);
    bmp.close();
    return (await aWebp(lienzo, sinExtension(archivo.name))) ?? archivo;
  } catch {
    return archivo;
  }
}

/**
 * Portada de categoria del catalogo web: recorte 4:3 centrado de hasta
 * 1200x900 (las tarjetas "Compra por categoria" son 4:3), WebP calidad 90.
 */
export async function reducirPortada(archivo: File): Promise<File> {
  try {
    const bmp = await createImageBitmap(archivo, { imageOrientation: 'from-image' });
    const ancho = Math.min(bmp.width, (bmp.height * 4) / 3);
    const alto = (ancho * 3) / 4;
    const destinoAncho = Math.min(1200, Math.round(ancho));
    const lienzo = document.createElement('canvas');
    lienzo.width = destinoAncho;
    lienzo.height = Math.round((destinoAncho * 3) / 4);
    const ctx = lienzo.getContext('2d');
    if (!ctx) return archivo;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, (bmp.width - ancho) / 2, (bmp.height - alto) / 2, ancho, alto, 0, 0, lienzo.width, lienzo.height);
    bmp.close();
    return (await aWebp(lienzo, sinExtension(archivo.name))) ?? archivo;
  } catch {
    return archivo;
  }
}
