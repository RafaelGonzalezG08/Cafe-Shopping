import type { Env } from '../tipos';
import { EMAIL_USUARIO_VENTAS_WEB, METODOS_PAGO, type MetodoPago } from '../enums';
import { ErrorApi, errorDatos } from '../errores';
import { ahora, nuevoId } from '../db';
import { desdeMs, diaRd } from '../comun/fechas';
import { enTandas, marcadores } from '../comun/lotes';
import { crearVenta, leerVenta } from '../ventas/servicio';
import { crearDesdeItems, crearDesdeTexto } from './servicio';

// Puerto de backend/src/web-orders/web-orders-relay.service.ts y
// web-sales-relay.service.ts. Lo corre un Cron Trigger cada 3 minutos, asi
// los pedidos del catalogo entran aunque la PC este apagada.
//
// Misma filosofia: algo se quita del relevo SOLO cuando ya no hace falta
// volver a verlo (se creo, o ya existia). Un error de datos que no se arregla
// solo cae como pedido pendiente; un error transitorio se deja en el relevo.

/** Por ciclo: el plan gratis limita las consultas por ejecucion (cada venta usa varias). */
export const MAX_POR_CICLO = 5;
/** Techo de ventas web automaticas por dia. */
export const MAX_POR_DIA = 60;
const MAX_ITEMS = 30;
const ESPERA_MS = 15000;

interface PedidoRelevo {
  codigo: string;
  texto: string;
}
interface ItemVentaRelevo {
  sku: string;
  cantidad: number;
  precio: number;
  talla?: string;
}
interface VentaRelevo {
  codigo: string;
  venta: {
    items: ItemVentaRelevo[];
    metodoPago: string;
    descuentoPct?: number;
    cliente?: { nombre?: string; telefono?: string } | null;
  };
}

type Pedir = (ruta: string, metodo?: string) => Promise<Response>;

/** Un error 400/409 de la API es "de datos": reintentar no lo arregla. */
const esErrorDeDatos = (e: unknown) => e instanceof ErrorApi && (e.status === 400 || e.status === 409);
const esDuplicado = (e: unknown) => /UNIQUE constraint failed: sales\.web_codigo/i.test(String((e as Error)?.message ?? e));

export async function revisarRelevo(env: Env): Promise<{ pedidos: number; ventas: number }> {
  const perfil = await env.DB.prepare(`SELECT relevo_pedidos_url, relevo_pedidos_clave FROM business_profile LIMIT 1`).first<{
    relevo_pedidos_url: string | null;
    relevo_pedidos_clave: string | null;
  }>();
  const url = perfil?.relevo_pedidos_url?.trim().replace(/\/$/, '');
  const clave = perfil?.relevo_pedidos_clave?.trim();
  if (!url || !clave) return { pedidos: 0, ventas: 0 };
  // El relevo propio (Worker "cafe-shopping-pedidos" de esta misma cuenta) se
  // llama por el Service Binding: por fetch() a su workers.dev Cloudflare
  // responde 404 sin entregar la peticion. Otro relevo cualquiera, por fetch.
  const llamar = env.RELEVO && esRelevoPropio(url) ? env.RELEVO.fetch.bind(env.RELEVO) : fetch;
  const pedir: Pedir = (ruta, metodo = 'GET') =>
    llamar(`${url}${ruta}`, { method: metodo, headers: { Authorization: `Bearer ${clave}` }, signal: AbortSignal.timeout(ESPERA_MS) });

  let pedidos = 0;
  let ventas = 0;
  try {
    pedidos = await revisarPedidos(env, pedir);
  } catch (e) {
    console.warn(`No se pudo revisar el relevo de pedidos: ${e}`);
  }
  try {
    ventas = await revisarVentas(env, pedir);
  } catch (e) {
    console.warn(`No se pudo revisar el relevo de ventas: ${e}`);
  }
  return { pedidos, ventas };
}

/** Nombre del Worker del relevo enlazado en wrangler.jsonc (services -> RELEVO). */
const WORKER_RELEVO = 'cafe-shopping-pedidos';

export function esRelevoPropio(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host.startsWith(`${WORKER_RELEVO}.`) && host.endsWith('.workers.dev');
  } catch {
    return false;
  }
}

async function quitar(pedir: Pedir, ruta: string) {
  try {
    await pedir(ruta, 'DELETE');
  } catch (e) {
    console.warn(`No se pudo quitar ${ruta} del relevo (se reintentara): ${e}`);
  }
}

async function revisarPedidos(env: Env, pedir: Pedir): Promise<number> {
  const r = await pedir('/pedidos');
  if (!r.ok) throw new Error(`el relevo respondio ${r.status}`);
  const lista = ((await r.json()) as PedidoRelevo[]).slice(0, MAX_POR_CICLO);
  let creados = 0;
  for (const p of lista) {
    try {
      await crearDesdeTexto(env.DB, p.texto);
      creados += 1;
    } catch (e) {
      // Duplicado (ya se habia creado): se quita igual. Cualquier otro error
      // deja el pedido en el relevo, para no perderlo en silencio.
      if (!(e instanceof ErrorApi && e.status === 409)) {
        console.warn(`Pedido ${p.codigo} del relevo no se pudo crear (se reintentara): ${e}`);
        continue;
      }
    }
    await quitar(pedir, `/pedidos/${encodeURIComponent(p.codigo)}`);
  }
  return creados;
}

async function revisarVentas(env: Env, pedir: Pedir): Promise<number> {
  const r = await pedir('/pos/ventas');
  if (!r.ok) throw new Error(`el relevo respondio ${r.status}`);
  const lista = (await r.json()) as VentaRelevo[];
  if (lista.length === 0) return 0;

  const usuario = await env.DB.prepare(`SELECT id FROM users WHERE email = ?1`).bind(EMAIL_USUARIO_VENTAS_WEB).first<{ id: string }>();
  if (!usuario) {
    console.error('No existe el usuario "Ventas web": no se pueden crear ventas del catalogo.');
    return 0;
  }
  const hoy = await env.DB.prepare(`SELECT COUNT(*) AS n FROM sales WHERE web_codigo IS NOT NULL AND fecha >= ?1`)
    .bind(desdeMs(diaRd(Date.now())))
    .first<{ n: number }>();
  const cupo = Math.max(0, MAX_POR_DIA - (hoy?.n ?? 0));
  if (cupo === 0) {
    console.warn(`Tope diario de ventas web (${MAX_POR_DIA}) alcanzado; ${lista.length} quedan en el relevo.`);
    return 0;
  }

  let creadas = 0;
  for (const v of lista.slice(0, Math.min(MAX_POR_CICLO, cupo))) {
    try {
      await crearVentaWeb(env.DB, v, usuario.id);
      creadas += 1;
    } catch (e) {
      if (esDuplicado(e)) {
        // Un ciclo anterior la creo pero no alcanzo a quitarla del relevo.
      } else if (esErrorDeDatos(e)) {
        try {
          await crearComoPendiente(env.DB, v, usuario.id, (e as ErrorApi).message);
        } catch (segundo) {
          if (!(segundo instanceof ErrorApi && segundo.status === 409)) {
            console.warn(`Venta ${v.codigo}: no se pudo crear ni como pendiente (se reintentara): ${segundo}`);
            continue;
          }
        }
      } else {
        console.warn(`Venta ${v.codigo} del relevo no se pudo crear (se reintentara): ${e}`);
        continue;
      }
    }
    await quitar(pedir, `/pos/ventas/${encodeURIComponent(v.codigo)}`);
  }
  return creadas;
}

async function crearVentaWeb(db: D1Database, v: VentaRelevo, userId: string) {
  const items = v.venta?.items;
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_ITEMS) {
    throw errorDatos(`La venta web tiene 0 o mas de ${MAX_ITEMS} productos.`);
  }
  for (const it of items) {
    const cantidad = Number(it?.cantidad);
    if (
      !it ||
      typeof it.sku !== 'string' ||
      !Number.isInteger(cantidad) ||
      cantidad < 1 ||
      cantidad > 999 ||
      !(Number(it.precio) > 0) ||
      (it.talla != null && (typeof it.talla !== 'string' || it.talla.length > 20))
    ) {
      throw errorDatos('Un producto de la venta web tiene datos invalidos.');
    }
  }
  const metodoPago = String(v.venta?.metodoPago || '').toUpperCase();
  if (!(METODOS_PAGO as readonly string[]).includes(metodoPago)) throw errorDatos(`Metodo de pago desconocido en la venta web: ${metodoPago}`);

  const skus = [...new Set(items.map((i) => i.sku.toUpperCase()))];
  const porSku = new Map<string, { id: string; nombre: string }>();
  for (const tanda of enTandas(skus)) {
    const { results } = await db
      .prepare(`SELECT id, nombre, sku FROM products WHERE UPPER(sku) IN (${marcadores(tanda.length)})`)
      .bind(...tanda)
      .all<{ id: string; nombre: string; sku: string }>();
    for (const p of results) porSku.set(p.sku.toUpperCase(), p);
  }
  const lineas = items.map((it) => {
    const p = porSku.get(it.sku.toUpperCase());
    const base = p?.nombre ?? `${it.sku} (no encontrado)`;
    const talla = it.talla?.trim();
    return {
      ...(p ? { productId: p.id } : {}),
      descripcion: talla ? `${base} (Size ${talla})` : base,
      cantidad: Number(it.cantidad),
      precioUnitario: Math.round(Number(it.precio) * 100) / 100,
    };
  });
  const clientId = await resolverCliente(db, v, metodoPago as MetodoPago);
  const descuentoPct = Math.max(0, Math.min(100, Number(v.venta?.descuentoPct) || 0));
  await crearVenta(db, leerVenta({ metodoPago, items: lineas, descuentoPct, webCodigo: v.codigo, ...(clientId ? { clientId } : {}) }), userId);
}

/** Cliente por los ultimos 8 digitos del telefono ("809-555-1234" = "+1 809 555 1234"); si no existe, se crea. */
async function resolverCliente(db: D1Database, v: VentaRelevo, metodo: MetodoPago): Promise<string | undefined> {
  const nombre = v.venta?.cliente?.nombre?.trim();
  const telefono = v.venta?.cliente?.telefono?.trim();
  const digitos = (telefono ?? '').replace(/\D/g, '');
  if (digitos.length < 7) {
    if (metodo === 'CREDITO') throw errorDatos('Una venta web a credito necesita el telefono del cliente.');
    return undefined;
  }
  const cola = digitos.slice(-8);
  const { results } = await db.prepare(`SELECT id, telefono FROM clients WHERE telefono LIKE ?1`).bind(`%${cola.split('').join('%')}%`).all<{ id: string; telefono: string }>();
  const existente = results.find((c) => c.telefono.replace(/\D/g, '').slice(-8) === cola);
  if (existente) return existente.id;
  const id = nuevoId();
  const t = ahora();
  await db
    .prepare(`INSERT INTO clients (id, nombre, telefono, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)`)
    .bind(id, nombre || `Cliente web ${cola}`, telefono ?? digitos, t)
    .run();
  return id;
}

async function crearComoPendiente(db: D1Database, v: VentaRelevo, userId: string, motivo: string) {
  const items = (v.venta?.items ?? []).map((it) => {
    const cantidad = Number(it?.cantidad) || 1;
    const precio = Number(it?.precio) || 0;
    const talla = typeof it?.talla === 'string' ? it.talla.trim() : '';
    const base = String(it?.sku ?? 'articulo');
    return { cantidad, nombre: talla ? `${base} (Size ${talla})` : base, sku: it?.sku ?? null, total: Math.round(precio * cantidad * 100) / 100 };
  });
  await crearDesdeItems(
    db,
    { codigo: v.codigo, items, total: items.reduce((s, i) => s + i.total, 0), nota: `Venta web ${v.codigo} - no se pudo crear como venta automatica: ${motivo}` },
    userId,
  );
}
