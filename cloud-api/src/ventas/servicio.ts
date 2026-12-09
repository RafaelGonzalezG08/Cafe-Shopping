import bcrypt from 'bcryptjs';
import type { Env } from '../tipos';
import { EstadoFactura, METODOS_PAGO, MetodoPago } from '../enums';
import { errorDatos, noEncontrado, prohibido } from '../errores';
import { ahora, auditar, fila, filas, nuevoId } from '../db';
import { enTandas, marcadores } from '../comun/lotes';
import { anioRd, desdeMs, hastaMs } from '../comun/fechas';
import { borrarArchivo } from '../comun/archivos';

// Puerto de backend/src/sales/sales.service.ts.
//
// Sin transacciones interactivas en D1: cada operacion que escribe arma
// TODAS sus sentencias y las manda en un solo db.batch(), que D1 aplica
// entero o nada. Lo que el backend comprobaba dentro de la transaccion se
// garantiza aqui con la propia base:
//   - stock: el trigger products_stock_no_negativo (migracion 0003) aborta
//     el lote si alguna linea dejaria el stock en negativo.
//   - numero de factura: se calcula DENTRO del INSERT (subconsulta MAX + 1),
//     asi que dos ventas a la vez no pueden leer el mismo maximo.
//   - referencias: las llaves foraneas rechazan un cliente/producto borrado.
// Antes del lote se valida igual, para dar el mensaje claro en el caso comun.

const TASA_POR_DEFECTO = 0.18;
const FECHAS_VENTA = { fechas: ['fecha', 'createdAt'] };
const FECHAS_FACTURA = { fechas: ['createdAt', 'updatedAt', 'sentWhatsappAt', 'whatsappProximoIntento'] };

export interface Item {
  productId?: string;
  descripcion: string;
  cantidad: number;
  precioUnitario: number;
}

export interface DatosVenta {
  items: Item[];
  metodoPago: MetodoPago;
  clientId?: string;
  tasaImpuesto?: number;
  descuentoPct?: number;
  fechaVencimiento?: string;
  esPedido?: boolean;
  fechaEntrega?: string;
  webCodigo?: string;
}

const redondear = (n: number) => Math.round(n * 100) / 100;

/** El descuento se resta del bruto ANTES del impuesto (se cobra impuesto sobre lo que de verdad se paga). */
export function calcularTotales(items: { cantidad: number; precioUnitario: number }[], tasa: number, descuentoPct = 0) {
  const bruto = items.reduce((s, i) => s + i.cantidad * i.precioUnitario, 0);
  const subtotal = redondear(bruto * (1 - descuentoPct / 100));
  const impuestos = redondear(subtotal * tasa);
  return { subtotal, impuestos, total: redondear(subtotal + impuestos) };
}

const esFechaIso = (v: unknown) => typeof v === 'string' && !Number.isNaN(Date.parse(v)) && /^\d{4}-\d{2}-\d{2}/.test(v);

/** Items con los mismos mensajes del SaleItemDto. "" en productId = articulo manual. */
export function leerItems(items: unknown): Item[] {
  if (!Array.isArray(items)) throw errorDatos('items must be an array');
  if (items.length < 1) throw errorDatos('La venta debe tener al menos un item.');
  const errores = new Set<string>();
  const limpios = items.map((crudo) => {
    const i = (crudo ?? {}) as Record<string, unknown>;
    for (const k of Object.keys(i)) {
      if (!['productId', 'descripcion', 'cantidad', 'precioUnitario'].includes(k)) errores.add(`property ${k} should not exist`);
    }
    const cantidad = Number(i.cantidad);
    const precio = Number(i.precioUnitario);
    if (i.productId != null && typeof i.productId !== 'string') errores.add('productId must be a string');
    if (typeof i.descripcion !== 'string') errores.add('descripcion must be a string');
    if (!Number.isInteger(cantidad) || cantidad < 1) errores.add('La cantidad debe ser al menos 1.');
    if (!(precio > 0)) errores.add('El precio unitario debe ser mayor a cero.');
    return {
      productId: (i.productId as string) || undefined,
      descripcion: i.descripcion as string,
      cantidad,
      precioUnitario: precio,
    };
  });
  if (errores.size) throw errorDatos([...errores]);
  return limpios;
}

export function leerVenta(cuerpo: unknown): DatosVenta {
  if (!cuerpo || typeof cuerpo !== 'object' || Array.isArray(cuerpo)) throw errorDatos('El cuerpo de la peticion no es valido.');
  const b = cuerpo as Record<string, unknown>;
  const permitidos = ['items', 'metodoPago', 'clientId', 'tasaImpuesto', 'descuentoPct', 'fechaVencimiento', 'esPedido', 'fechaEntrega', 'webCodigo'];
  const errores: string[] = Object.keys(b).filter((k) => !permitidos.includes(k)).map((k) => `property ${k} should not exist`);
  if (!METODOS_PAGO.includes(b.metodoPago as MetodoPago)) errores.push('Metodo de pago invalido.');
  if (b.clientId != null && typeof b.clientId !== 'string') errores.push('clientId must be a string');
  if (b.tasaImpuesto != null && !(typeof b.tasaImpuesto === 'number' && b.tasaImpuesto >= 0)) {
    errores.push('tasaImpuesto must not be less than 0');
  }
  if (b.descuentoPct != null) {
    const d = Number(b.descuentoPct);
    if (Number.isNaN(d)) errores.push('descuentoPct must be a number');
    else if (d < 0) errores.push('El descuento no puede ser negativo.');
    else if (d > 100) errores.push('El descuento no puede ser mayor a 100%.');
  }
  if (b.fechaVencimiento != null && !esFechaIso(b.fechaVencimiento)) errores.push('fechaVencimiento must be a valid ISO 8601 date string');
  if (b.fechaEntrega != null && !esFechaIso(b.fechaEntrega)) errores.push('La fecha de entrega no es valida.');
  if (b.webCodigo != null && typeof b.webCodigo !== 'string') errores.push('webCodigo must be a string');
  let items: Item[] = [];
  try {
    items = leerItems(b.items);
  } catch (e) {
    const m = (e as { mensaje?: string | string[] }).mensaje;
    errores.push(...(Array.isArray(m) ? m : [String(m)]));
  }
  if (errores.length) throw errorDatos(errores);
  return {
    items,
    metodoPago: b.metodoPago as MetodoPago,
    clientId: (b.clientId as string) || undefined,
    tasaImpuesto: b.tasaImpuesto as number | undefined,
    descuentoPct: b.descuentoPct == null ? undefined : Number(b.descuentoPct),
    fechaVencimiento: (b.fechaVencimiento as string) || undefined,
    esPedido: b.esPedido === true,
    fechaEntrega: (b.fechaEntrega as string) || undefined,
    webCodigo: (b.webCodigo as string) || undefined,
  };
}

async function tasaPorDefecto(db: D1Database): Promise<number> {
  const p = await db.prepare(`SELECT tasa_impuesto FROM business_profile LIMIT 1`).first<{ tasa_impuesto: number }>();
  return p ? Number(p.tasa_impuesto) : TASA_POR_DEFECTO;
}

/**
 * El carrito del POS vive en el navegador: si mientras tanto se borro el
 * cliente o un producto, se dice exactamente que quitar en vez de dejar que
 * la llave foranea tumbe la venta con un mensaje generico.
 */
async function validarReferencias(db: D1Database, clientId: string | undefined, items: Item[]) {
  if (clientId && !(await db.prepare(`SELECT 1 FROM clients WHERE id = ?1`).bind(clientId).first())) {
    throw errorDatos('El cliente seleccionado ya no existe (se pudo haber borrado). Busca al cliente otra vez o quitalo de la venta.');
  }
  const ids = [...new Set(items.map((i) => i.productId).filter((x): x is string => Boolean(x)))];
  const existen = new Set<string>();
  for (const tanda of enTandas(ids)) {
    const { results } = await db.prepare(`SELECT id FROM products WHERE id IN (${marcadores(tanda.length)})`).bind(...tanda).all<{ id: string }>();
    for (const r of results) existen.add(r.id);
  }
  const faltan = [...new Set(items.filter((i) => i.productId && !existen.has(i.productId)).map((i) => `"${i.descripcion}"`))];
  if (faltan.length) {
    throw errorDatos(
      `Ya no estan en el inventario: ${faltan.join(', ')}. Quitalos del carrito y, si siguen a la venta, vuelve a agregarlos o ponlos como articulo manual.`,
    );
  }
}

/**
 * Mensaje claro de stock insuficiente: se revisa antes del lote para el caso
 * comun. Si dos cajas cobran la ultima pieza a la vez, ambas pueden pasar
 * esta revision, pero el trigger aborta el lote de la segunda (ver
 * ejecutarConStock).
 * `devueltas`: piezas que la misma operacion devuelve antes (al corregir).
 */
async function revisarStock(db: D1Database, items: Item[], devueltas = new Map<string, number>()) {
  const pedidas = new Map<string, { cantidad: number; descripcion: string }>();
  for (const i of items) {
    if (!i.productId) continue;
    const prev = pedidas.get(i.productId);
    pedidas.set(i.productId, { cantidad: (prev?.cantidad ?? 0) + i.cantidad, descripcion: prev?.descripcion ?? i.descripcion });
  }
  const ids = [...pedidas.keys()];
  for (const tanda of enTandas(ids)) {
    const { results } = await db
      .prepare(`SELECT id, nombre, stock FROM products WHERE id IN (${marcadores(tanda.length)})`)
      .bind(...tanda)
      .all<{ id: string; nombre: string; stock: number }>();
    for (const p of results) {
      const quedan = p.stock + (devueltas.get(p.id) ?? 0);
      const quiere = pedidas.get(p.id)!.cantidad;
      if (quiere > quedan) {
        throw errorDatos(`No hay stock suficiente de "${p.nombre}": quedan ${quedan} y se intentaron vender ${quiere}.`);
      }
    }
  }
}

/** Corre el lote y traduce el aborto del trigger de stock a un mensaje legible. */
async function ejecutarConStock(db: D1Database, sentencias: D1PreparedStatement[]) {
  try {
    await db.batch(sentencias);
  } catch (e) {
    if (/STOCK_INSUFICIENTE/.test(String((e as Error)?.message ?? e))) {
      throw errorDatos('Otra venta se llevo las ultimas piezas mientras cobrabas. Revisa el stock y vuelve a intentarlo.');
    }
    throw e;
  }
}

/** Sentencias para insertar las lineas; el costo se copia del catalogo en el momento (nunca del cliente). */
function insertarItems(db: D1Database, saleId: string, items: Item[]) {
  return items.map((i) =>
    db
      .prepare(
        `INSERT INTO sale_items (id, sale_id, product_id, descripcion, cantidad, precio_unitario, costo_unitario, total)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, COALESCE((SELECT costo_unitario FROM products WHERE id = ?3), 0), ?7)`,
      )
      .bind(nuevoId(), saleId, i.productId ?? null, i.descripcion, i.cantidad, i.precioUnitario, redondear(i.cantidad * i.precioUnitario)),
  );
}

function moverStock(db: D1Database, items: { productId?: string | null; cantidad: number }[], signo: 1 | -1) {
  return items
    .filter((i) => i.productId)
    .map((i) => db.prepare(`UPDATE products SET stock = stock + ?1, updated_at = ?2 WHERE id = ?3`).bind(signo * i.cantidad, ahora(), i.productId));
}

async function verificarClave(db: D1Database, userId: string, clave: unknown) {
  if (typeof clave !== 'string' || clave.length < 1) throw errorDatos('Debes ingresar la clave del administrador.');
  const u = await db.prepare(`SELECT password_hash FROM users WHERE id = ?1`).bind(userId).first<{ password_hash: string }>();
  if (!u) throw noEncontrado('Usuario no encontrado.');
  if (!(await bcrypt.compare(clave, u.password_hash))) throw prohibido('Clave de administrador incorrecta.');
}

/** Venta completa: cliente, usuario, lineas, factura y abonos. */
export async function obtenerVenta(db: D1Database, id: string) {
  const venta = fila<Record<string, unknown>>(await db.prepare(`SELECT * FROM sales WHERE id = ?1`).bind(id).first(), FECHAS_VENTA);
  if (!venta) throw noEncontrado('Venta no encontrada.');
  const [cliente, usuario, items, factura, abonos] = await db.batch([
    db.prepare(`SELECT * FROM clients WHERE id = ?1`).bind(venta.clientId ?? ''),
    db.prepare(`SELECT id, nombre FROM users WHERE id = ?1`).bind(venta.userId),
    db.prepare(`SELECT * FROM sale_items WHERE sale_id = ?1 ORDER BY rowid`).bind(id),
    db.prepare(`SELECT * FROM invoices WHERE sale_id = ?1`).bind(id),
    db.prepare(`SELECT * FROM payments WHERE sale_id = ?1 ORDER BY fecha`).bind(id),
  ]);
  const uno = (r: D1Result, op?: Parameters<typeof fila>[1]) => fila((r.results[0] as Record<string, unknown>) ?? null, op);
  return {
    ...venta,
    client: uno(cliente, { fechas: ['createdAt', 'updatedAt', 'lastReminderSentAt'] }),
    user: uno(usuario),
    items: filas(items.results as Record<string, unknown>[]),
    invoice: uno(factura, FECHAS_FACTURA),
    payments: filas(abonos.results as Record<string, unknown>[], { fechas: ['fecha', 'createdAt'] }),
  };
}

/** Ultimas 200 ventas del rango, con cliente (resumido), factura y lineas. */
export async function listarVentas(db: D1Database, { from, to, clientId }: { from?: string; to?: string; clientId?: string }) {
  const cond: string[] = [];
  const val: unknown[] = [];
  const agregar = (sql: string, v: unknown) => {
    val.push(v);
    cond.push(sql.replace('?', `?${val.length}`));
  };
  if (from) agregar('s.fecha >= ?', desdeMs(from));
  if (to) agregar('s.fecha <= ?', hastaMs(to));
  if (clientId) agregar('s.client_id = ?', clientId);
  const { results } = await db
    .prepare(
      `SELECT s.*, c.nombre AS c_nombre, c.telefono AS c_telefono FROM sales s LEFT JOIN clients c ON c.id = s.client_id
       ${cond.length ? `WHERE ${cond.join(' AND ')}` : ''} ORDER BY s.fecha DESC LIMIT 200`,
    )
    .bind(...val)
    .all<Record<string, unknown>>();

  const ids = results.map((r) => r.id as string);
  const facturas = new Map<string, unknown>();
  const items = new Map<string, unknown[]>();
  for (const tanda of enTandas(ids)) {
    const m = marcadores(tanda.length);
    const [f, it] = await db.batch([
      db.prepare(`SELECT * FROM invoices WHERE sale_id IN (${m})`).bind(...tanda),
      db.prepare(`SELECT * FROM sale_items WHERE sale_id IN (${m}) ORDER BY rowid`).bind(...tanda),
    ]);
    for (const x of filas<{ saleId: string }>(f.results as Record<string, unknown>[], FECHAS_FACTURA)) facturas.set(x.saleId, x);
    for (const x of filas<{ saleId: string }>(it.results as Record<string, unknown>[])) {
      items.set(x.saleId, [...(items.get(x.saleId) ?? []), x]);
    }
  }
  return results.map(({ c_nombre, c_telefono, ...r }) => {
    const v = fila<Record<string, unknown>>(r, FECHAS_VENTA)!;
    return {
      ...v,
      client: v.clientId ? { id: v.clientId, nombre: c_nombre, telefono: c_telefono } : null,
      invoice: facturas.get(v.id as string) ?? null,
      items: items.get(v.id as string) ?? [],
    };
  });
}

export async function crearVenta(db: D1Database, dto: DatosVenta, userId: string) {
  if (dto.metodoPago === MetodoPago.CREDITO && !dto.clientId) {
    throw errorDatos('Una venta a credito requiere seleccionar un cliente.');
  }
  await validarReferencias(db, dto.clientId, dto.items);
  await revisarStock(db, dto.items);

  const tasa = dto.tasaImpuesto ?? (await tasaPorDefecto(db));
  const descuentoPct = dto.descuentoPct ?? 0;
  const t = calcularTotales(dto.items, tasa, descuentoPct);
  const id = nuevoId();
  const momento = ahora();
  const prefijo = `FAC-${anioRd(momento)}-`;

  const sentencias = [
    db
      .prepare(
        `INSERT INTO sales (id, fecha, subtotal, impuestos, total, descuento_pct, metodo_pago, user_id, client_id, web_codigo, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?2)`,
      )
      .bind(id, momento, t.subtotal, t.impuestos, t.total, descuentoPct, dto.metodoPago, userId, dto.clientId ?? null, dto.webCodigo ?? null),
    ...insertarItems(db, id, dto.items),
    ...moverStock(db, dto.items, -1),
    // Numero consecutivo del año: el MAXIMO como numero (no como texto:
    // "FAC-2026-7" ordena despues de "FAC-2026-00012") + 1, calculado dentro
    // del mismo INSERT para que dos ventas simultaneas no saquen el mismo.
    db
      .prepare(
        `INSERT INTO invoices (id, sale_id, numero, estado, created_at, updated_at)
         VALUES (?1, ?2, ?3 || printf('%05d', 1 + COALESCE(
           (SELECT MAX(CAST(substr(numero, length(?3) + 1) AS INTEGER)) FROM invoices WHERE substr(numero, 1, length(?3)) = ?3), 0)),
           ?4, ?5, ?5)`,
      )
      .bind(nuevoId(), id, prefijo, EstadoFactura.PENDIENTE, momento),
  ];
  if (dto.metodoPago === MetodoPago.CREDITO) {
    sentencias.push(
      db
        .prepare(`INSERT INTO client_debts (id, client_id, sale_id, amount_total, amount_paid, due_date, status, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, 0, ?5, 'PENDIENTE', ?6, ?6)`)
        .bind(nuevoId(), dto.clientId, id, t.total, dto.fechaVencimiento ? new Date(dto.fechaVencimiento).getTime() : null, momento),
    );
  }
  if (dto.esPedido) {
    sentencias.push(
      db
        .prepare(`INSERT INTO orders (id, sale_id, estado, fecha_entrega, created_at, updated_at) VALUES (?1, ?2, 'PENDIENTE', ?3, ?4, ?4)`)
        .bind(nuevoId(), id, dto.fechaEntrega ? desdeMs(dto.fechaEntrega) : null, momento),
    );
  }
  await ejecutarConStock(db, sentencias);
  await auditar(db, 'Sale', id, 'CREATE', userId, { total: t.total, metodoPago: dto.metodoPago });
  return obtenerVenta(db, id);
}

/**
 * Corrige una factura ya emitida (lineas y/o a quien esta facturada). ADMIN
 * y ademas su propia clave: afecta reportes, inventario y posibles deudas.
 * `clientId`: omitido = se deja el actual, id = refacturar, null = consumidor final.
 */
export async function corregirVenta(db: D1Database, id: string, cuerpo: Record<string, unknown>, userId: string) {
  const permitidos = ['adminPassword', 'clientId', 'items'];
  const sobran = Object.keys(cuerpo).filter((k) => !permitidos.includes(k));
  if (sobran.length) throw errorDatos(sobran.map((k) => `property ${k} should not exist`));
  if (cuerpo.clientId != null && typeof cuerpo.clientId !== 'string') throw errorDatos('clientId must be a string');
  const items = leerItems(cuerpo.items);
  await verificarClave(db, userId, cuerpo.adminPassword);

  const existente = await db.prepare(`SELECT * FROM sales WHERE id = ?1`).bind(id).first<Record<string, any>>();
  if (!existente) throw noEncontrado('Venta no encontrada.');
  const [itemsViejos, deudaR] = await db.batch([
    db.prepare(`SELECT product_id, cantidad FROM sale_items WHERE sale_id = ?1`).bind(id),
    db.prepare(`SELECT id, amount_paid FROM client_debts WHERE sale_id = ?1 LIMIT 1`).bind(id),
  ]);
  const viejos = itemsViejos.results as { product_id: string | null; cantidad: number }[];
  const deuda = deudaR.results[0] as { id: string; amount_paid: number } | undefined;

  const nuevoClientId: string | null = cuerpo.clientId === undefined ? existente.client_id : (cuerpo.clientId as string) || null;
  const cambiaCliente = nuevoClientId !== existente.client_id;
  if (cambiaCliente) {
    if (nuevoClientId) {
      if (!(await db.prepare(`SELECT 1 FROM clients WHERE id = ?1`).bind(nuevoClientId).first())) {
        throw noEncontrado('El cliente seleccionado ya no existe.');
      }
    } else if (existente.metodo_pago === MetodoPago.CREDITO) {
      throw errorDatos(
        'Una venta a credito tiene que quedar a nombre de un cliente: es quien debe el dinero. Elige otro cliente en vez de quitarlo.',
      );
    }
  }
  await validarReferencias(db, undefined, items);

  const subtotal = Number(existente.subtotal);
  const tasa = subtotal > 0 ? Number(existente.impuestos) / subtotal : await tasaPorDefecto(db);
  // El descuento original se mantiene: corregir una linea no le quita al cliente el descuento ya dado.
  const t = calcularTotales(items, tasa, Number(existente.descuento_pct));
  if (deuda && t.total < Number(deuda.amount_paid)) {
    throw errorDatos(
      `No se puede bajar el total a RD$ ${t.total.toFixed(2)}: el cliente ya abono RD$ ${Number(deuda.amount_paid).toFixed(2)} de esta cuenta. Revisa los abonos antes de corregir la factura.`,
    );
  }
  const devueltas = new Map<string, number>();
  for (const v of viejos) if (v.product_id) devueltas.set(v.product_id, (devueltas.get(v.product_id) ?? 0) + v.cantidad);
  await revisarStock(db, items, devueltas);

  const momento = ahora();
  await ejecutarConStock(db, [
    ...moverStock(db, viejos.map((v) => ({ productId: v.product_id, cantidad: v.cantidad })), 1),
    db.prepare(`DELETE FROM sale_items WHERE sale_id = ?1`).bind(id),
    db.prepare(`UPDATE sales SET subtotal = ?1, impuestos = ?2, total = ?3, client_id = ?4 WHERE id = ?5`).bind(t.subtotal, t.impuestos, t.total, nuevoClientId, id),
    ...insertarItems(db, id, items),
    ...moverStock(db, items, -1),
    // La deuda sigue a la factura (monto y cliente).
    ...(deuda
      ? [
          db
            .prepare(`UPDATE client_debts SET amount_total = ?1, client_id = COALESCE(?2, client_id), updated_at = ?3 WHERE id = ?4`)
            .bind(t.total, nuevoClientId, momento, deuda.id),
        ]
      : []),
    // La imagen vieja ya no refleja la correccion: se vuelve a dibujar donde se necesite.
    sentenciaFacturaDesactualizada(db, id, momento),
  ]);
  await auditar(db, 'Sale', id, 'UPDATE', userId, {
    accion: 'correccion-factura',
    totalAnterior: Number(existente.total),
    totalNuevo: t.total,
    ...(cambiaCliente ? { clienteAnterior: existente.client_id, clienteNuevo: nuevoClientId } : {}),
  });
  return obtenerVenta(db, id);
}

/** Borra pngUrl y deja la factura en PENDIENTE: la imagen se vuelve a dibujar en el dispositivo. */
export function sentenciaFacturaDesactualizada(db: D1Database, saleId: string, momento = ahora()) {
  return db
    .prepare(`UPDATE invoices SET png_url = NULL, pdf_url = NULL, estado = ?1, updated_at = ?2 WHERE sale_id = ?3`)
    .bind(EstadoFactura.PENDIENTE, momento, saleId);
}

/** Elimina la venta y su factura y devuelve las piezas. Nunca si el cliente ya abono algo. */
export async function eliminarVenta(env: Env, id: string, cuerpo: Record<string, unknown>, userId: string) {
  const db = env.DB;
  const sobran = Object.keys(cuerpo).filter((k) => k !== 'adminPassword');
  if (sobran.length) throw errorDatos(sobran.map((k) => `property ${k} should not exist`));
  await verificarClave(db, userId, cuerpo.adminPassword);

  const venta = await db.prepare(`SELECT id, total FROM sales WHERE id = ?1`).bind(id).first<{ id: string; total: number }>();
  if (!venta) throw noEncontrado('Venta no encontrada.');
  const [itemsR, facturaR, deudaR] = await db.batch([
    db.prepare(`SELECT product_id, cantidad FROM sale_items WHERE sale_id = ?1`).bind(id),
    db.prepare(`SELECT numero, png_url FROM invoices WHERE sale_id = ?1`).bind(id),
    db.prepare(`SELECT id, amount_paid FROM client_debts WHERE sale_id = ?1 LIMIT 1`).bind(id),
  ]);
  const items = itemsR.results as { product_id: string | null; cantidad: number }[];
  const factura = facturaR.results[0] as { numero: string; png_url: string | null } | undefined;
  const deuda = deudaR.results[0] as { id: string; amount_paid: number } | undefined;
  if (deuda && Number(deuda.amount_paid) > 0) {
    throw errorDatos(
      `No se puede eliminar esta factura: el cliente ya abono RD$ ${Number(deuda.amount_paid).toFixed(2)} a esta cuenta. ` +
        `Borrarla haria desaparecer el registro de ese dinero. Corrige la factura en vez de eliminarla.`,
    );
  }

  // sale_items y orders caen en cascada; abonos, deuda y factura se borran a mano.
  await db.batch([
    ...moverStock(db, items.map((i) => ({ productId: i.product_id, cantidad: i.cantidad })), 1),
    db.prepare(`DELETE FROM payments WHERE sale_id = ?1`).bind(id),
    db.prepare(`DELETE FROM client_debts WHERE sale_id = ?1`).bind(id),
    db.prepare(`DELETE FROM invoices WHERE sale_id = ?1`).bind(id),
    db.prepare(`DELETE FROM sales WHERE id = ?1`).bind(id),
  ]);
  await borrarArchivo(env, factura?.png_url);
  await auditar(db, 'Sale', id, 'DELETE', userId, {
    numeroFactura: factura?.numero,
    total: Number(venta.total),
    piezasDevueltas: items.filter((i) => i.product_id).map((i) => ({ productId: i.product_id, cantidad: i.cantidad })),
  });
  return { id, deleted: true, numeroFactura: factura?.numero ?? null };
}
