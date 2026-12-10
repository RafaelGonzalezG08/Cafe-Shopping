/**
 * A que servidor habla la app: el backend de esta PC (como siempre) o la API
 * en la nube (Cloudflare, funciona con la PC apagada).
 *
 * - Si la app se abrio DESDE la nube (el celular o el navegador entrando a la
 *   direccion de la nube), siempre es la nube: no hay PC de por medio.
 * - Si no (app de escritorio, o el celular entrando por la WiFi a la PC), lo
 *   decide quien inicia sesion con el selector del Login. Por defecto la nube
 *   (el negocio se paso a la nube el 2026-12-10); "Esta PC" queda como respaldo.
 */

export const URL_NUBE = (import.meta.env.VITE_NUBE_URL || 'https://cafe-shopping-api.joserafaelg0812.workers.dev').replace(/\/$/, '');

const CLAVE = 'cafe-shopping:servidor';
export type Servidor = 'pc' | 'nube';

/**
 * El backend de la PC. El puerto es fijo porque nativo.js ya lo fija asi: 3000
 * en desarrollo suelto (npm run start:dev), 3010 en el empaquetado. Se usa el
 * host desde donde se abrio la pagina, asi la misma build sirve en la PC
 * (localhost) y en un celular en la misma WiFi (la IP de la PC).
 */
const PUERTO_PC = import.meta.env.DEV ? 3000 : 3010;
const BASE_PC = import.meta.env.VITE_API_URL
  ? import.meta.env.VITE_API_URL.replace(/\/api\/?$/, '')
  : `${window.location.protocol}//${window.location.hostname}:${PUERTO_PC}`;

/** true si esta pagina la sirvio la propia nube. */
export const abiertaDesdeLaNube = window.location.origin === URL_NUBE;

export function servidorActual(): Servidor {
  if (abiertaDesdeLaNube) return 'nube';
  try {
    return localStorage.getItem(CLAVE) === 'pc' ? 'pc' : 'nube';
  } catch {
    return 'nube';
  }
}

export function elegirServidor(s: Servidor) {
  try {
    localStorage.setItem(CLAVE, s);
  } catch {
    // Sin localStorage (modo privado estricto): se queda en la nube.
  }
}

export const esNube = () => servidorActual() === 'nube';

/** Raiz del servidor elegido, sin "/api" (para /uploads/...). */
export const baseServidor = () => (esNube() ? URL_NUBE : BASE_PC);
