// Cache permanente de las fotos de productos (y portadas y logo).
//
// Por que: con internet lento (paso en la PC del negocio el 19-dic: 1 MB en
// 12 s, peticiones colgadas 20-60 s) cada foto tardaba en salir, y la cache
// normal del navegador no ayudaba (la app de escritorio la borra al abrir).
// Aqui cada foto se baja UNA vez y despues sale del dispositivo al instante.
//
// Solo toca /catalogo/fotos/...: esas direcciones nunca cambian de contenido
// (la clave lleva la fecha de subida), asi que lo guardado nunca queda viejo.
// Todo lo demas (API, facturas, la app) pasa derecho, sin cache.

const CACHE = 'fotos-v1';
const ES_FOTO = /\/catalogo\/fotos\/(products|categorias|branding)\/[^/?#]+$/;
const EN_PARALELO = 3;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

/** Pide la foto en modo CORS: asi no queda "opaca" (Chrome les cobra ~7 MB de cuota a cada una). */
async function bajar(url) {
  const r = await fetch(new Request(url, { mode: 'cors', credentials: 'omit' }));
  if (r.ok) {
    const cache = await caches.open(CACHE);
    await cache.put(url, r.clone());
  }
  return r;
}

self.addEventListener('fetch', (e) => {
  const url = e.request.url.split('?')[0];
  if (e.request.method !== 'GET' || !ES_FOTO.test(url)) return;
  e.respondWith(
    (async () => {
      const guardada = await caches.match(url, { cacheName: CACHE });
      if (guardada) return guardada;
      try {
        return await bajar(url);
      } catch {
        // Sin red y sin copia: que el <img> falle como siempre.
        return fetch(e.request);
      }
    })(),
  );
});

// Precarga en segundo plano: la app manda la lista de fotos actuales; se bajan
// las que falten (pocas a la vez para no ahogar una conexion lenta) y se
// borran las de productos que ya no existen.
let precargando = null;
self.addEventListener('message', (e) => {
  if (e.data?.tipo !== 'precargar-fotos' || !Array.isArray(e.data.urls)) return;
  const urls = [...new Set(e.data.urls.map((u) => String(u).split('?')[0]).filter((u) => ES_FOTO.test(u)))];
  const trabajo = (precargando ?? Promise.resolve()).then(() => precargar(urls));
  precargando = trabajo.catch(() => {});
  e.waitUntil(precargando);
});

async function precargar(urls) {
  const cache = await caches.open(CACHE);
  const guardadas = new Set((await cache.keys()).map((r) => r.url));
  const faltan = urls.filter((u) => !guardadas.has(u));
  let i = 0;
  const obrero = async () => {
    while (i < faltan.length) {
      const url = faltan[i++];
      try {
        await bajar(url);
      } catch {
        // Se reintenta en la proxima precarga.
      }
    }
  };
  await Promise.all(Array.from({ length: EN_PARALELO }, obrero));

  // Limpieza: solo si la lista vino completa (la manda la app con todos los productos).
  const vigentes = new Set(urls);
  for (const r of await cache.keys()) {
    if (/\/catalogo\/fotos\/products\//.test(r.url) && !vigentes.has(r.url)) await cache.delete(r);
  }
}
