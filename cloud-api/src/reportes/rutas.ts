import { Hono } from 'hono';
import type { Context } from 'hono';
import type { AppEnv } from '../tipos';
import { ESTADOS_DEUDA_CON_SALDO, METODOS_PAGO, MetodoPago, Rol } from '../enums';
import { fila } from '../db';
import { requiereRol, requiereSesion } from '../auth/middleware';
import { desdeMs, diaRd, hastaMs } from '../comun/fechas';

// Puerto de backend/src/reports. Las sumas y agrupaciones se hacen en SQL:
// recorrer todo el historial en JavaScript gastaria el presupuesto de CPU.
export const rutasReportes = new Hono<AppEnv>();
rutasReportes.use('*', requiereSesion);
const contabilidad = requiereRol(Rol.ADMIN, Rol.CONTABILIDAD);

type Agrupar = 'day' | 'week' | 'month' | 'year';
type Tipo = 'VENTA' | 'ABONO' | 'GASTO';

const redondear = (n: number) => Math.round(n * 100) / 100;
const lista = (xs: readonly string[]) => xs.map((x) => `'${x}'`).join(', ');
const CONTADO = lista(METODOS_PAGO.filter((m) => m !== MetodoPago.CREDITO));
const CON_SALDO = lista(ESTADOS_DEUDA_CON_SALDO);
/** Dia "YYYY-MM-DD" en hora de RD de una columna en milisegundos, dentro de SQL. */
const DIA_RD = (col: string) => `strftime('%Y-%m-%d', (${col} - 14400000) / 1000, 'unixepoch')`;

/** Sin "desde": todo el historial. "Hasta" incluye el dia completo; sin el, hasta ahora. */
function rango(c: Context<AppEnv>) {
  const from = c.req.query('from');
  const to = c.req.query('to');
  return { desde: from ? desdeMs(from) : 0, hasta: to ? hastaMs(to) : Date.now() };
}

/**
 * Semana ISO ("2026-W50") de un dia "YYYY-MM-DD". La semana 1 es la que
 * contiene el 4 de enero. (El backend de escritorio no corregia por el dia de
 * la semana en que cae el 4 de enero y algunos años numeraba una de menos.)
 */
function semanaIso(dia: string): string {
  const [a, m, d] = dia.split('-').map(Number);
  const t = new Date(Date.UTC(a, m - 1, d));
  const n = (t.getUTCDay() + 6) % 7;
  t.setUTCDate(t.getUTCDate() - n + 3);
  const cuatroEnero = new Date(Date.UTC(t.getUTCFullYear(), 0, 4));
  const semana = 1 + Math.round(((t.getTime() - cuatroEnero.getTime()) / 86400000 - 3 + ((cuatroEnero.getUTCDay() + 6) % 7)) / 7);
  return `${t.getUTCFullYear()}-W${String(semana).padStart(2, '0')}`;
}

function clavePeriodo(dia: string, g: Agrupar) {
  if (g === 'year') return dia.slice(0, 4);
  if (g === 'month') return dia.slice(0, 7);
  if (g === 'week') return semanaIso(dia);
  return dia;
}

async function ventasPorPeriodo(db: D1Database, desde: number, hasta: number, g: Agrupar) {
  const { results } = await db
    .prepare(
      `SELECT ${DIA_RD('fecha')} AS dia, COUNT(*) AS ventas, SUM(subtotal) AS subtotal, SUM(impuestos) AS impuestos, SUM(total) AS total
       FROM sales WHERE fecha >= ?1 AND fecha <= ?2 GROUP BY dia`,
    )
    .bind(desde, hasta)
    .all<{ dia: string; ventas: number; subtotal: number; impuestos: number; total: number }>();
  const grupos = new Map<string, { periodo: string; ventas: number; subtotal: number; impuestos: number; total: number }>();
  for (const r of results) {
    const k = clavePeriodo(r.dia, g);
    const e = grupos.get(k) ?? { periodo: k, ventas: 0, subtotal: 0, impuestos: 0, total: 0 };
    e.ventas += r.ventas;
    e.subtotal += r.subtotal;
    e.impuestos += r.impuestos;
    e.total += r.total;
    grupos.set(k, e);
  }
  return [...grupos.values()]
    .map((b) => ({ ...b, subtotal: redondear(b.subtotal), impuestos: redondear(b.impuestos), total: redondear(b.total) }))
    .sort((a, b) => a.periodo.localeCompare(b.periodo));
}

function aCsv(filas: Record<string, unknown>[]): string {
  if (filas.length === 0) return '';
  const cab = Object.keys(filas[0]);
  const esc = (v: unknown) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cab.join(','), ...filas.map((f) => cab.map((h) => esc(f[h])).join(','))].join('\n');
}

const csv = (c: Context<AppEnv>, nombre: string, filas: Record<string, unknown>[]) =>
  c.body(aCsv(filas), 200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${nombre}"` });

const agrupar = (c: Context<AppEnv>): Agrupar => {
  const g = c.req.query('group');
  return g === 'week' || g === 'month' || g === 'year' ? g : 'day';
};

/** Resumen del Dashboard: hoy y el mes en curso, en hora de RD. */
rutasReportes.get('/dashboard', async (c) => {
  const db = c.env.DB;
  const hoy = diaRd(Date.now());
  const inicioDia = desdeMs(hoy);
  const inicioMes = desdeMs(`${hoy.slice(0, 7)}-01`);
  const [vHoy, deudas, recientes, gMes, vMes, cMes, aMes] = await db.batch<Record<string, number>>([
    db.prepare(`SELECT COALESCE(SUM(total), 0) AS total, COUNT(*) AS n FROM sales WHERE fecha >= ?1`).bind(inicioDia),
    db.prepare(`SELECT COALESCE(SUM(amount_total - amount_paid), 0) AS saldo FROM client_debts WHERE status IN (${CON_SALDO})`),
    db.prepare(`SELECT * FROM expenses ORDER BY fecha DESC LIMIT 5`),
    db.prepare(`SELECT COALESCE(SUM(monto), 0) AS s FROM expenses WHERE fecha >= ?1`).bind(inicioMes),
    db.prepare(`SELECT COALESCE(SUM(total), 0) AS s FROM sales WHERE fecha >= ?1`).bind(inicioMes),
    db.prepare(`SELECT COALESCE(SUM(total), 0) AS s FROM sales WHERE fecha >= ?1 AND metodo_pago IN (${CONTADO})`).bind(inicioMes),
    db.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE fecha >= ?1`).bind(inicioMes),
  ]);
  const gastosMes = gMes.results[0].s;
  return c.json({
    ventasHoy: { total: redondear(vHoy.results[0].total), cantidad: vHoy.results[0].n },
    deudaTotalPendiente: redondear(deudas.results[0].saldo),
    gastosDelMes: redondear(gastosMes),
    saldoEnCajaMes: redondear(cMes.results[0].s + aMes.results[0].s - gastosMes),
    balanceTotalMes: redondear(vMes.results[0].s - gastosMes),
    gastosRecientes: recientes.results.map((g) => fila(g, { fechas: ['fecha', 'createdAt'] })),
  });
});

rutasReportes.get('/sales', contabilidad, async (c) => {
  const { desde, hasta } = rango(c);
  return c.json(await ventasPorPeriodo(c.env.DB, desde, hasta, agrupar(c)));
});

rutasReportes.get('/sales/export', contabilidad, async (c) => {
  const { desde, hasta } = rango(c);
  return csv(c, 'reporte-ventas.csv', await ventasPorPeriodo(c.env.DB, desde, hasta, agrupar(c)));
});

/** Margen por producto con el costo copiado en cada linea al vender (no el costo actual). Solo ADMIN. */
rutasReportes.get('/costs', requiereRol(Rol.ADMIN), async (c) => {
  const { desde, hasta } = rango(c);
  const { results } = await c.env.DB.prepare(
    `SELECT si.product_id, MIN(si.descripcion) AS nombre, p.sku,
            SUM(si.cantidad) AS unidades, SUM(si.total) AS ingresos, SUM(si.cantidad * si.costo_unitario) AS costo
     FROM sale_items si JOIN sales s ON s.id = si.sale_id LEFT JOIN products p ON p.id = si.product_id
     WHERE s.fecha >= ?1 AND s.fecha <= ?2
     GROUP BY COALESCE(si.product_id, 'manual:' || si.descripcion)`,
  )
    .bind(desde, hasta)
    .all<{ product_id: string | null; nombre: string; sku: string | null; unidades: number; ingresos: number; costo: number }>();
  const productos = results
    .map((b) => {
      const utilidad = b.ingresos - b.costo;
      return {
        productId: b.product_id,
        nombre: b.nombre,
        sku: b.sku,
        unidades: b.unidades,
        ingresos: redondear(b.ingresos),
        costo: redondear(b.costo),
        utilidad: redondear(utilidad),
        margenPct: b.ingresos > 0 ? redondear((utilidad / b.ingresos) * 100) : 0,
      };
    })
    .sort((a, b) => b.utilidad - a.utilidad);
  const ingresos = productos.reduce((s, p) => s + p.ingresos, 0);
  const costo = productos.reduce((s, p) => s + p.costo, 0);
  return c.json({
    totales: {
      ingresos: redondear(ingresos),
      costo: redondear(costo),
      utilidad: redondear(ingresos - costo),
      margenPct: ingresos > 0 ? redondear(((ingresos - costo) / ingresos) * 100) : 0,
    },
    productos,
  });
});

rutasReportes.get('/clients/debts', contabilidad, async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT d.id, c.nombre, c.telefono, d.amount_total, d.amount_paid, d.due_date, d.status
     FROM client_debts d JOIN clients c ON c.id = d.client_id WHERE d.status IN (${CON_SALDO}) ORDER BY d.due_date ASC`,
  ).all<{ id: string; nombre: string; telefono: string; amount_total: number; amount_paid: number; due_date: number | null; status: string }>();
  return c.json(
    results.map((d) => ({
      id: d.id,
      cliente: d.nombre,
      telefono: d.telefono,
      montoTotal: d.amount_total,
      montoPagado: d.amount_paid,
      saldo: redondear(d.amount_total - d.amount_paid),
      vencimiento: d.due_date == null ? null : new Date(d.due_date).toISOString(),
      status: d.status,
    })),
  );
});

rutasReportes.get('/expenses', contabilidad, async (c) => {
  const { desde, hasta } = rango(c);
  const { results } = await c.env.DB.prepare(
    `SELECT categoria, SUM(monto) AS monto FROM expenses WHERE fecha >= ?1 AND fecha <= ?2 GROUP BY categoria ORDER BY MIN(rowid)`,
  )
    .bind(desde, hasta)
    .all<{ categoria: string; monto: number }>();
  return c.json({
    total: redondear(results.reduce((s, r) => s + r.monto, 0)),
    categorias: results.map((r) => ({ categoria: r.categoria, monto: redondear(r.monto) })),
  });
});

/**
 * saldoEnCaja = lo que de verdad entro (contado + abonos) menos gastos.
 * balanceTotal = todo lo vendido (credito incluido) menos gastos. neto === balanceTotal.
 */
rutasReportes.get('/cashflow', contabilidad, async (c) => {
  const { desde, hasta } = rango(c);
  const db = c.env.DB;
  const [v, ct, ab, g] = await db.batch<{ s: number }>([
    db.prepare(`SELECT COALESCE(SUM(total), 0) AS s FROM sales WHERE fecha >= ?1 AND fecha <= ?2`).bind(desde, hasta),
    db.prepare(`SELECT COALESCE(SUM(total), 0) AS s FROM sales WHERE fecha >= ?1 AND fecha <= ?2 AND metodo_pago IN (${CONTADO})`).bind(desde, hasta),
    db.prepare(`SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE fecha >= ?1 AND fecha <= ?2`).bind(desde, hasta),
    db.prepare(`SELECT COALESCE(SUM(monto), 0) AS s FROM expenses WHERE fecha >= ?1 AND fecha <= ?2`).bind(desde, hasta),
  ]);
  const ingresos = v.results[0].s;
  const egresos = g.results[0].s;
  const cobrado = ct.results[0].s + ab.results[0].s;
  return c.json({
    ingresos: redondear(ingresos),
    egresos: redondear(egresos),
    neto: redondear(ingresos - egresos),
    cobrado: redondear(cobrado),
    saldoEnCaja: redondear(cobrado - egresos),
    balanceTotal: redondear(ingresos - egresos),
  });
});

/** Libro de transacciones: ventas, abonos y gastos juntos, lo mas reciente primero. */
async function transacciones(c: Context<AppEnv>) {
  const { desde, hasta } = rango(c);
  const validos: Tipo[] = ['VENTA', 'ABONO', 'GASTO'];
  const pedidos = (c.req.query('tipo') ?? '')
    .split(',')
    .map((t) => t.trim().toUpperCase())
    .filter((t): t is Tipo => (validos as string[]).includes(t));
  const tipos = pedidos.length ? pedidos : validos;
  const metodo = c.req.query('metodoPago') || undefined;
  const userId = c.req.query('userId') || undefined;
  // Los gastos no tienen metodo de pago: con ese filtro no pueden aparecer.
  const conGastos = tipos.includes('GASTO') && !metodo;
  const db = c.env.DB;

  const filtro = (base: unknown[], extra: [string, unknown][]) => {
    const vals = [...base];
    const sql = extra
      .filter(([, v]) => v !== undefined)
      .map(([col, v]) => {
        vals.push(v);
        return ` AND ${col} = ?${vals.length}`;
      })
      .join('');
    return { sql, vals };
  };
  const consultas: { tipo: Tipo; stmt: D1PreparedStatement }[] = [];
  if (tipos.includes('VENTA')) {
    const f = filtro([desde, hasta], [['s.metodo_pago', metodo], ['s.user_id', userId]]);
    consultas.push({
      tipo: 'VENTA',
      stmt: db
        .prepare(
          `SELECT s.id, s.fecha, s.total AS monto, s.metodo_pago, c.nombre AS cliente, u.nombre AS usuario, i.numero, i.estado, i.png_url
           FROM sales s LEFT JOIN clients c ON c.id = s.client_id LEFT JOIN users u ON u.id = s.user_id LEFT JOIN invoices i ON i.sale_id = s.id
           WHERE s.fecha >= ?1 AND s.fecha <= ?2${f.sql}`,
        )
        .bind(...f.vals),
    });
  }
  if (tipos.includes('ABONO')) {
    const f = filtro([desde, hasta], [['p.metodo', metodo]]);
    consultas.push({
      tipo: 'ABONO',
      stmt: db
        .prepare(
          `SELECT p.id, p.fecha, p.amount AS monto, p.metodo AS metodo_pago, p.sale_id, c.nombre AS cliente, i.numero, i.png_url
           FROM payments p JOIN sales s ON s.id = p.sale_id LEFT JOIN clients c ON c.id = s.client_id LEFT JOIN invoices i ON i.sale_id = s.id
           WHERE p.fecha >= ?1 AND p.fecha <= ?2${f.sql}`,
        )
        .bind(...f.vals),
    });
  }
  if (conGastos) {
    const f = filtro([desde, hasta], [['e.user_id', userId]]);
    consultas.push({
      tipo: 'GASTO',
      stmt: db
        .prepare(
          `SELECT e.id, e.fecha, e.monto, e.descripcion, e.categoria, u.nombre AS usuario
           FROM expenses e LEFT JOIN users u ON u.id = e.user_id WHERE e.fecha >= ?1 AND e.fecha <= ?2${f.sql}`,
        )
        .bind(...f.vals),
    });
  }
  const resultados = consultas.length ? await db.batch<Record<string, any>>(consultas.map((q) => q.stmt)) : [];

  let items = consultas.flatMap(({ tipo }, i) =>
    resultados[i].results.map((r) => {
      const base = { fechaMs: r.fecha as number, monto: redondear(r.monto) };
      if (tipo === 'VENTA') {
        return {
          ...base, id: `venta-${r.id}`, tipo, signo: 'INGRESO' as const,
          descripcion: r.metodo_pago === 'CREDITO' ? 'Venta a credito' : 'Venta de contado',
          metodoPago: r.metodo_pago, cliente: r.cliente ?? null, usuario: r.usuario ?? null,
          referencia: r.numero ?? null, estado: r.estado ?? null, saleId: r.id, facturaPngUrl: r.png_url ?? null,
        };
      }
      if (tipo === 'ABONO') {
        return {
          ...base, id: `abono-${r.id}`, tipo, signo: 'INGRESO' as const, descripcion: 'Abono a cuenta',
          metodoPago: r.metodo_pago, cliente: r.cliente ?? null, usuario: null,
          referencia: r.numero ?? null, estado: null, saleId: r.sale_id, facturaPngUrl: r.png_url ?? null,
        };
      }
      return {
        ...base, id: `gasto-${r.id}`, tipo, signo: 'EGRESO' as const, descripcion: r.descripcion,
        metodoPago: null, cliente: null, usuario: r.usuario ?? null,
        referencia: r.categoria, estado: null, saleId: null, facturaPngUrl: null,
      };
    }),
  );

  const q = c.req.query('q')?.trim().toLowerCase();
  if (q) items = items.filter((t) => [t.descripcion, t.cliente, t.usuario, t.referencia].some((v) => v?.toLowerCase().includes(q)));
  items.sort((a, b) => b.fechaMs - a.fechaMs);

  let ingresos = 0;
  let egresos = 0;
  for (const t of items) {
    if (t.signo === 'INGRESO') ingresos += t.monto;
    else egresos += t.monto;
  }
  return {
    items: items.map(({ fechaMs, ...t }) => ({ ...t, fecha: new Date(fechaMs).toISOString() })),
    totales: { ingresos: redondear(ingresos), egresos: redondear(egresos), neto: redondear(ingresos - egresos) },
  };
}

rutasReportes.get('/transactions', contabilidad, async (c) => c.json(await transacciones(c)));

rutasReportes.get('/transactions/export', contabilidad, async (c) => {
  const { items } = await transacciones(c);
  return csv(
    c,
    'transacciones.csv',
    items.map((t) => ({
      fecha: t.fecha,
      tipo: t.tipo,
      descripcion: t.descripcion,
      referencia: t.referencia ?? '',
      cliente: t.cliente ?? '',
      usuario: t.usuario ?? '',
      metodoPago: t.metodoPago ?? '',
      signo: t.signo,
      monto: t.monto,
    })),
  );
});
