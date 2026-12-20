import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiUrl, urlConToken } from './api';
import { esNube, URL_NUBE } from './servidor';
import { productsApi } from '../api/products.api';
import { useAuthStore } from '../store/auth.store';
import type { Product } from '../types';

const FOTO_PUBLICA = /^\/uploads\/((?:products|categorias|branding)\/[^/?#]+)/;

/**
 * Direccion de una foto de producto, portada o logo.
 *
 * Con la nube va por /catalogo/fotos/ (la misma ruta publica del catalogo
 * web, sin token): asi la direccion no cambia con cada inicio de sesion y el
 * dispositivo la guarda para siempre (ver public/sw-fotos.js). Antes llevaba
 * ?token=..., cada sesion era una direccion nueva y todas se volvian a bajar.
 * Con el backend de la PC sigue como siempre (/uploads con token).
 */
export function urlFoto(url: string): string {
  if (url.startsWith('http')) return url;
  const publica = esNube() ? FOTO_PUBLICA.exec(url) : null;
  if (publica) return `${URL_NUBE}/catalogo/fotos/${publica[1]}`;
  return urlConToken(apiUrl(url));
}

/** Registra la cache de fotos. Sin soporte (o en desarrollo) no pasa nada: las fotos cargan como siempre. */
export function registrarCacheFotos() {
  if (!('serviceWorker' in navigator) || import.meta.env.DEV) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw-fotos.js').catch(() => {});
  });
}

const CACHE = 'fotos-v1';
const CLAVE_PRECARGA = 'cafe-shopping:precargar-fotos';

/**
 * Bajar TODAS las fotos por adelantado. Por defecto si, salvo con datos
 * moviles o con el "ahorro de datos" del celular: ahi solo se guardan las que
 * se van viendo. Se puede cambiar en Configuracion, por dispositivo.
 */
export function precargaActiva(): boolean {
  try {
    const guardado = localStorage.getItem(CLAVE_PRECARGA);
    if (guardado !== null) return guardado === '1';
  } catch {
    // sin localStorage: se decide por la conexion
  }
  const conexion = (navigator as Navigator & { connection?: { saveData?: boolean; type?: string; effectiveType?: string } }).connection;
  if (conexion?.saveData || conexion?.type === 'cellular' || /2g/.test(conexion?.effectiveType ?? '')) return false;
  return true;
}

export function elegirPrecarga(activa: boolean) {
  try {
    localStorage.setItem(CLAVE_PRECARGA, activa ? '1' : '0');
  } catch {
    // no pasa nada: se queda con lo de por defecto
  }
}

/** Cuantas fotos hay guardadas y cuanto ocupan. null si este dispositivo no tiene cache de fotos. */
export async function infoCacheFotos(): Promise<{ fotos: number; bytes: number } | null> {
  if (!('caches' in window)) return null;
  if (!(await caches.has(CACHE))) return { fotos: 0, bytes: 0 };
  const cache = await caches.open(CACHE);
  const claves = await cache.keys();
  let bytes = 0;
  for (const r of claves) {
    const respuesta = await cache.match(r);
    if (respuesta) bytes += (await respuesta.blob()).size;
  }
  return { fotos: claves.length, bytes };
}

/** Libera el espacio: las fotos se vuelven a bajar solo cuando se vean (o en la proxima precarga si esta activa). */
export async function borrarCacheFotos(): Promise<void> {
  if ('caches' in window) await caches.delete(CACHE);
}

/**
 * Con la sesion abierta y la nube, baja en segundo plano las fotos que el
 * dispositivo todavia no tiene (productos nuevos incluidos) y suelta las de
 * productos borrados. Usa la misma lista que la pantalla de Productos.
 */
export function usePrecargaFotos() {
  const token = useAuthStore((s) => s.token);
  const activa = Boolean(token) && esNube() && 'serviceWorker' in navigator && !import.meta.env.DEV && precargaActiva();
  const { data: productos } = useQuery<Product[]>({
    queryKey: ['products', 'all'],
    queryFn: () => productsApi.list(true),
    enabled: activa,
    staleTime: 10 * 60 * 1000,
    refetchInterval: 15 * 60 * 1000,
  });

  useEffect(() => {
    if (!activa || !productos?.length) return;
    const urls = productos.filter((p) => p.imageUrl).map((p) => urlFoto(p.imageUrl!));
    // Espera un poco: primero lo que la pantalla esta mostrando.
    const t = window.setTimeout(async () => {
      const registro = await navigator.serviceWorker.ready.catch(() => null);
      registro?.active?.postMessage({ tipo: 'precargar-fotos', urls });
    }, 4000);
    return () => window.clearTimeout(t);
  }, [activa, productos]);
}
