import { Hono } from 'hono';
import bcrypt from 'bcryptjs';
import type { AppEnv } from '../tipos';
import { ESTADOS_DEUDA, ESTADOS_DEUDA_CON_SALDO, EstadoDeuda, METODOS_PAGO, Rol, type MetodoPago } from '../enums';
import { errorDatos, noEncontrado, prohibido } from '../errores';
import { ahora, auditar, fila, nuevoId } from '../db';
import { requiereRol, requiereSesion } from '../auth/middleware';
import { enTandas, marcadores } from '../comun/lotes';
import { sentenciaFacturaDesactualizada } from '../ventas/servicio';
import { datosEnvio, envioDirecto, perfilNegocio } from '../facturas/rutas';

// Puerto de backend/src/client-debts.
export const rutasCobros = new Hono<AppEnv>();
rutasCobros.use('*', requiereSesion);

const FECHAS_DEUDA = { fechas: ['dueDate', 'createdAt', 'updatedAt'] };
const CON_SALDO = ESTADOS_DEUDA_CON_SALDO.map((e) => `'${e}'`).join(', ');

rutasCobros.get('/', async (c) => {
  const status = c.req.query('status');
  if (status && !ESTADOS_DEUDA.includes(status as EstadoDeuda)) throw errorDatos('Estado invalido.');
  const { results } = await c.env.DB.prepare(
    `SELECT d.*, c.nombre AS c_nombre, c.telefono AS c_telefono, c.last_reminder_sent_at AS c_recordatorio
     FROM client_debts d JOIN clients c ON c.id = d.client_id
     WHERE d.status ${status ? '= ?1' : `IN (${CON_SALDO})`}
     ORDER BY d.due_date ASC`,
  )
    .bind(...(status ? [status] : []))
    .all<Record<string, unknown>>();

  const saleIds = [...new Set(results.map((d) => d.sale_id as string | null).filter((x): x is string => Boolean(x)))];
  const ventas = new Map<string, unknown>();
  for (const tanda of enTandas(saleIds)) {
    const { results: vs } = await c.env.DB.prepare(
      `SELECT s.id, s.fecha, s.total, i.numero, i.png_url, i.estado FROM sales s LEFT JOIN invoices i ON i.sale_id = s.id
       WHERE s.id IN (${marcadores(tanda.length)})`,
    )
      .bind(...tanda)
      .all<{ id: string; fecha: number; total: number; numero: string | null; png_url: string | null; estado: string | null }>();
    for (const v of vs) {
      ventas.set(v.id, {
        id: v.id,
        fecha: new Date(v.fecha).toISOString(),
        total: v.total,
        invoice: v.numero ? { numero: v.numero, pngUrl: v.png_url, estado: v.estado } : null,
      });
    }
  }
  return c.json(
    results.map(({ c_nombre, c_telefono, c_recordatorio, ...d }) => {
      const deuda = fila<Record<string, unknown>>(d, FECHAS_DEUDA)!;
      return {
        ...deuda,
        client: {
          id: deuda.clientId,
          nombre: c_nombre,
          telefono: c_telefono,
          lastReminderSentAt: c_recordatorio == null ? null : new Date(c_recordatorio as number).toISOString(),
        },
        sale: deuda.saleId ? (ventas.get(deuda.saleId as string) ?? null) : null,
      };
    }),
  );
});

/**
 * Registra un abono. El saldo y el estado se calculan DENTRO del UPDATE
 * (no con lo leido antes): dos abonos a la vez no pueden pasarse del saldo.
 * El abono solo se inserta si la misma condicion se cumple, en el mismo lote.
 * Una deuda VENCIDA con saldo sigue VENCIDA (pasarla a PARCIAL la sacaba
 * del filtro de vencidas).
 */
rutasCobros.post('/:id/payments', requiereRol(Rol.ADMIN, Rol.CAJERO, Rol.CONTABILIDAD), async (c) => {
  const id = c.req.param('id');
  const b = ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  const errores = Object.keys(b).filter((k) => k !== 'amount' && k !== 'metodo').map((k) => `property ${k} should not exist`);
  if (typeof b.amount !== 'number' || Number.isNaN(b.amount)) errores.push('amount must be a number conforming to the specified constraints');
  else if (!(b.amount > 0)) errores.push('El monto del abono debe ser mayor a cero.');
  if (!METODOS_PAGO.includes(b.metodo as MetodoPago)) errores.push('metodo must be one of the following values: ' + METODOS_PAGO.join(', '));
  if (errores.length) throw errorDatos(errores);
  const monto = b.amount as number;

  const deuda = await c.env.DB.prepare(`SELECT * FROM client_debts WHERE id = ?1`).bind(id).first<Record<string, any>>();
  if (!deuda) throw noEncontrado('Deuda no encontrada.');
  if (!deuda.sale_id) throw errorDatos('Esta deuda no tiene una venta/factura asociada, no se le pueden registrar abonos.');
  const saldo = Number(deuda.amount_total) - Number(deuda.amount_paid);
  if (monto > saldo + 0.01) throw errorDatos(`El abono (${monto}) supera el saldo pendiente (${saldo.toFixed(2)}).`);

  const t = ahora();
  const cabe = `amount_paid + ?2 <= amount_total + 0.01`;
  const [, actualizado] = await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO payments (id, sale_id, amount, fecha, metodo, created_at)
       SELECT ?3, sale_id, ?2, ?4, ?5, ?4 FROM client_debts WHERE id = ?1 AND ${cabe}`,
    ).bind(id, monto, nuevoId(), t, b.metodo),
    c.env.DB.prepare(
      `UPDATE client_debts SET
         status = CASE
           WHEN amount_paid + ?2 >= amount_total - 0.01 THEN 'PAGADA'
           WHEN status = 'VENCIDA' OR (due_date IS NOT NULL AND due_date < ?3) THEN 'VENCIDA'
           ELSE 'PARCIAL' END,
         amount_paid = amount_paid + ?2, updated_at = ?3
       WHERE id = ?1 AND ${cabe}`,
    ).bind(id, monto, t),
    sentenciaFacturaDesactualizada(c.env.DB, deuda.sale_id, t),
  ]);
  if (actualizado.meta.changes === 0) {
    throw errorDatos('El saldo de esta cuenta cambio mientras registrabas el abono. Revisa el saldo y vuelve a intentarlo.');
  }
  const nueva = fila<Record<string, unknown>>(await c.env.DB.prepare(`SELECT * FROM client_debts WHERE id = ?1`).bind(id).first(), FECHAS_DEUDA)!;
  await auditar(c.env.DB, 'ClientDebt', id, 'UPDATE', c.get('usuario').userId, { abono: monto, nuevoEstado: nueva.status });
  return c.json(nueva, 201);
});

/** Elimina un abono (pide la clave de quien lo hace). El saldo vuelve a como estaba. */
rutasCobros.delete('/payments/:paymentId', requiereRol(Rol.ADMIN, Rol.CONTABILIDAD), async (c) => {
  const paymentId = c.req.param('paymentId');
  const b = ((await c.req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  const sobran = Object.keys(b).filter((k) => k !== 'password');
  if (sobran.length) throw errorDatos(sobran.map((k) => `property ${k} should not exist`));
  if (typeof b.password !== 'string' || b.password.length < 1) throw errorDatos('Debes ingresar tu clave.');
  const userId = c.get('usuario').userId;
  const u = await c.env.DB.prepare(`SELECT password_hash FROM users WHERE id = ?1`).bind(userId).first<{ password_hash: string }>();
  if (!u) throw noEncontrado('Usuario no encontrado.');
  if (!(await bcrypt.compare(b.password, u.password_hash))) throw prohibido('Clave incorrecta.');

  const abono = await c.env.DB.prepare(`SELECT sale_id, amount FROM payments WHERE id = ?1`).bind(paymentId).first<{ sale_id: string; amount: number }>();
  if (!abono) throw noEncontrado('Abono no encontrado.');
  const deuda = await c.env.DB.prepare(`SELECT id FROM client_debts WHERE sale_id = ?1 LIMIT 1`).bind(abono.sale_id).first<{ id: string }>();
  if (!deuda) throw noEncontrado('No se encontro la cuenta por cobrar de este abono.');

  const t = ahora();
  const pagado = `MAX(0, amount_paid - ?2)`;
  await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE client_debts SET
         status = CASE
           WHEN ${pagado} >= amount_total - 0.01 THEN 'PAGADA'
           WHEN due_date IS NOT NULL AND due_date < ?3 THEN 'VENCIDA'
           WHEN ${pagado} <= 0.01 THEN 'PENDIENTE'
           ELSE 'PARCIAL' END,
         amount_paid = ${pagado}, updated_at = ?3
       WHERE id = ?1`,
    ).bind(deuda.id, abono.amount, t),
    c.env.DB.prepare(`DELETE FROM payments WHERE id = ?1`).bind(paymentId),
    sentenciaFacturaDesactualizada(c.env.DB, abono.sale_id, t),
  ]);
  const estado = await c.env.DB.prepare(`SELECT status FROM client_debts WHERE id = ?1`).bind(deuda.id).first<{ status: string }>();
  await auditar(c.env.DB, 'ClientDebt', deuda.id, 'UPDATE', userId, {
    accion: 'eliminar-abono',
    abonoEliminado: Number(abono.amount),
    nuevoEstado: estado?.status,
  });
  return c.json({ id: paymentId, deleted: true });
});

/** Recordatorio de saldo por WhatsApp (envio directo desde el dispositivo, ver facturas/rutas.ts). */
rutasCobros.post('/:id/remind', requiereRol(Rol.ADMIN, Rol.CAJERO, Rol.CONTABILIDAD), async (c) => {
  const id = c.req.param('id');
  const d = await c.env.DB.prepare(
    `SELECT d.*, c.telefono FROM client_debts d JOIN clients c ON c.id = d.client_id WHERE d.id = ?1`,
  )
    .bind(id)
    .first<Record<string, any>>();
  if (!d) throw noEncontrado('Deuda no encontrada.');
  if (d.status === EstadoDeuda.PAGADA) throw errorDatos('Esta deuda ya esta saldada. No se puede enviar un recordatorio.');
  if (!d.telefono) throw errorDatos('El cliente no tiene un telefono registrado.');
  if (!d.sale_id) throw errorDatos('Esta deuda no tiene una venta/factura asociada.');

  const saldo = Math.max(0, Number(d.amount_total) - Number(d.amount_paid));
  const v = await datosEnvio(c.env.DB, d.sale_id, 'El cliente no tiene un telefono registrado.');
  const negocio = await perfilNegocio(c.env.DB);
  const mensaje =
    `Hola ${v.cliente}, le saludamos de ${negocio.nombre}. ` +
    `Le recordamos su saldo pendiente de RD$ ${saldo.toFixed(2)} (factura ${v.factura.numero}). ` +
    `Cualquier duda, con gusto le ayudamos. ¡Gracias!`;

  // Solo informativo ("ultimo recordatorio: hace X"), no bloquea otro envio.
  await c.env.DB.prepare(`UPDATE clients SET last_reminder_sent_at = ?1 WHERE id = ?2`).bind(ahora(), d.client_id).run();
  await auditar(c.env.DB, 'Client', d.client_id, 'UPDATE', c.get('usuario').userId, { accion: 'recordatorio-whatsapp', debtId: id });
  return c.json(envioDirecto(mensaje, v.factura.pngUrl, v.telefono), 201);
});

/** Marca VENCIDA las deudas con saldo cuya fecha limite ya paso. Lo corre el Cron Trigger diario. */
export async function marcarVencidas(db: D1Database): Promise<number> {
  const r = await db
    .prepare(`UPDATE client_debts SET status = 'VENCIDA', updated_at = ?1 WHERE status IN ('PENDIENTE', 'PARCIAL') AND due_date < ?1`)
    .bind(ahora())
    .run();
  return r.meta.changes;
}

