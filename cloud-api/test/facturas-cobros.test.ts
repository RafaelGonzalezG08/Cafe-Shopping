import { env, createScheduledController, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import worker from '../src/index';
import { crearAdmin, crearUsuario, pedir } from './ayuda';

let admin: string;
let cajero: string;
let contab: string;
let cliente: string;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

beforeAll(async () => {
  admin = await crearAdmin();
  cajero = await crearUsuario(admin, 'cajero@x.com', 'CAJERO');
  contab = await crearUsuario(admin, 'conta@x.com', 'CONTABILIDAD');
  cliente = (await pedir('/clients', { metodo: 'POST', token: cajero, cuerpo: { nombre: 'Rosa Diaz', telefono: '18095550000' } })).body.id;
});

async function ventaCredito(total = 1000, extra: Record<string, unknown> = {}) {
  const r = await pedir('/sales', {
    metodo: 'POST',
    token: cajero,
    cuerpo: { metodoPago: 'CREDITO', clientId: cliente, tasaImpuesto: 0, items: [{ descripcion: 'Aretes', cantidad: 1, precioUnitario: total }], ...extra },
  });
  return r.body;
}
const deudaDe = (saleId: string) => env.DB.prepare(`SELECT * FROM client_debts WHERE sale_id = ?1`).bind(saleId).first<any>();
const subir = (saleId: string, huella: string, bytes: Uint8Array = PNG) => {
  const f = new FormData();
  f.append('imagen', new File([bytes], 'f.png', { type: 'image/png' }));
  f.append('huella', huella);
  return pedir(`/invoices/venta/${saleId}/imagen`, { metodo: 'POST', token: cajero, form: f });
};

describe('facturas', () => {
  it('html con huella y logo incrustado; la imagen se guarda en R2 con el numero', async () => {
    await env.ARCHIVOS.put('logo/logo.png', new Uint8Array([9, 9, 9]), { httpMetadata: { contentType: 'image/png' } });
    await env.DB.prepare(`UPDATE business_profile SET nombre = 'Joyeria Rosa', logo_url = '/uploads/logo/logo.png'`).run();
    const v = await ventaCredito();

    const h = await pedir(`/invoices/venta/${v.id}/html`, { token: cajero });
    expect(h.status).toBe(200);
    expect(h.body.numero).toBe(v.invoice.numero);
    expect(h.body.huella).toMatch(/^[0-9a-f]{64}$/);
    expect(h.body.html).toContain('Joyeria Rosa');
    expect(h.body.html).toContain('Rosa Diaz');
    expect(h.body.html).toContain('data:image/png;base64,CQkJ');
    // Fecha larga en español, hora de RD.
    expect(h.body.html).toMatch(/de \w+ de \d{4}/);

    const noPng = await subir(v.id, h.body.huella, new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]));
    expect(noPng.body.message).toBe('La imagen de la factura debe ser un PNG.');
    const vieja = await subir(v.id, 'otra-huella');
    expect(vieja.status).toBe(409);

    const ok = await subir(v.id, h.body.huella);
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ estado: 'GENERADA', ultimoError: null });
    expect(ok.body.pngUrl).toMatch(new RegExp(`^/uploads/invoices/${v.invoice.numero}\\.png\\?v=\\d+$`));
    const guardada = await env.ARCHIVOS.get(`invoices/${v.invoice.numero}.png`);
    expect(guardada?.httpMetadata?.contentType).toBe('image/png');
  });

  it('enviar por WhatsApp: exige imagen y devuelve el envio directo', async () => {
    const v = await ventaCredito(500);
    const sinImagen = await pedir(`/sales/${v.id}/send-invoice-whatsapp`, { metodo: 'POST', token: cajero });
    expect(sinImagen.status).toBe(400);
    expect(sinImagen.body.message).toContain('todavia no tiene su imagen');

    const h = await pedir(`/invoices/venta/${v.id}/html`, { token: cajero });
    await subir(v.id, h.body.huella);
    const r = await pedir(`/sales/${v.id}/send-invoice-whatsapp`, { metodo: 'POST', token: cajero });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ modo: 'directo', telefono: '18095550000' });
    expect(r.body.mensaje).toBe(`Hola Rosa Diaz, gracias por su compra en Joyeria Rosa. Adjuntamos su factura ${v.invoice.numero} por un total de 500.00.`);
    expect(r.body.imagenUrl).toMatch(/^\/uploads\/invoices\//);

    const sinCliente = await pedir('/sales', { metodo: 'POST', token: cajero, cuerpo: { metodoPago: 'EFECTIVO', items: [{ descripcion: 'x', cantidad: 1, precioUnitario: 5 }] } });
    const e = await pedir(`/sales/${sinCliente.body.id}/send-invoice-whatsapp`, { metodo: 'POST', token: cajero });
    expect(e.body.message).toBe('La venta no tiene un cliente con telefono asociado.');
  });
});

describe('cobros', () => {
  it('lista las deudas con saldo, con cliente y venta', async () => {
    const r = await pedir('/client-debts', { token: cajero });
    expect(r.status).toBe(200);
    expect(r.body.length).toBeGreaterThanOrEqual(2);
    expect(r.body[0].client).toMatchObject({ id: cliente, nombre: 'Rosa Diaz', lastReminderSentAt: null });
    expect(r.body[0].sale.invoice.numero).toMatch(/^FAC-/);
    expect((await pedir('/client-debts?status=PAGADA', { token: cajero })).body).toEqual([]);
  });

  it('abonos: estado, tope del saldo, factura desactualizada y abonos simultaneos', async () => {
    const v = await ventaCredito(1000);
    const d = await deudaDe(v.id);
    const h = await pedir(`/invoices/venta/${v.id}/html`, { token: cajero });
    await subir(v.id, h.body.huella);

    const mal = await pedir(`/client-debts/${d.id}/payments`, { metodo: 'POST', token: cajero, cuerpo: { amount: 0, metodo: 'EFECTIVO' } });
    expect(mal.body.message).toEqual(['El monto del abono debe ser mayor a cero.']);
    const demas = await pedir(`/client-debts/${d.id}/payments`, { metodo: 'POST', token: cajero, cuerpo: { amount: 1500, metodo: 'EFECTIVO' } });
    expect(demas.body.message).toBe('El abono (1500) supera el saldo pendiente (1000.00).');

    const a1 = await pedir(`/client-debts/${d.id}/payments`, { metodo: 'POST', token: cajero, cuerpo: { amount: 300, metodo: 'EFECTIVO' } });
    expect(a1.status).toBe(201);
    expect(a1.body).toMatchObject({ amountPaid: 300, status: 'PARCIAL' });
    const venta = await pedir(`/sales/${v.id}`, { token: cajero });
    expect(venta.body.invoice).toMatchObject({ pngUrl: null, estado: 'PENDIENTE' });
    expect(venta.body.payments).toHaveLength(1);
    // La factura nueva lleva el abono: la huella cambia.
    expect((await pedir(`/invoices/venta/${v.id}/html`, { token: cajero })).body.huella).not.toBe(h.body.huella);

    // Dos abonos de 700 a la vez sobre un saldo de 700: entra uno solo.
    const juntos = await Promise.all([1, 2].map(() => pedir(`/client-debts/${d.id}/payments`, { metodo: 'POST', token: cajero, cuerpo: { amount: 700, metodo: 'TARJETA' } })));
    expect(juntos.map((r) => r.status).sort()).toEqual([201, 400]);
    const fin = await deudaDe(v.id);
    expect(fin).toMatchObject({ amount_paid: 1000, status: 'PAGADA' });
    expect((await env.DB.prepare(`SELECT COUNT(*) AS n FROM payments WHERE sale_id = ?1`).bind(v.id).first<any>()).n).toBe(2);
  });

  it('vencida con saldo sigue vencida; eliminar abono pide clave y rol', async () => {
    const v = await ventaCredito(800, { fechaVencimiento: '2020-01-01' });
    const d = await deudaDe(v.id);
    const a = await pedir(`/client-debts/${d.id}/payments`, { metodo: 'POST', token: cajero, cuerpo: { amount: 100, metodo: 'EFECTIVO' } });
    expect(a.body.status).toBe('VENCIDA');

    const pago = await env.DB.prepare(`SELECT id FROM payments WHERE sale_id = ?1`).bind(v.id).first<any>();
    expect((await pedir(`/client-debts/payments/${pago.id}`, { metodo: 'DELETE', token: cajero, cuerpo: { password: 'clave123' } })).status).toBe(403);
    const mala = await pedir(`/client-debts/payments/${pago.id}`, { metodo: 'DELETE', token: contab, cuerpo: { password: 'nop' } });
    expect(mala.body.message).toBe('Clave incorrecta.');
    const ok = await pedir(`/client-debts/payments/${pago.id}`, { metodo: 'DELETE', token: contab, cuerpo: { password: 'clave123' } });
    expect(ok.body).toEqual({ id: pago.id, deleted: true });
    expect(await deudaDe(v.id)).toMatchObject({ amount_paid: 0, status: 'VENCIDA' });
  });

  it('recordatorio: mensaje con saldo, guarda la fecha; no si esta saldada', async () => {
    const v = await ventaCredito(400);
    const d = await deudaDe(v.id);
    const h = await pedir(`/invoices/venta/${v.id}/html`, { token: cajero });
    await subir(v.id, h.body.huella);
    const r = await pedir(`/client-debts/${d.id}/remind`, { metodo: 'POST', token: cajero });
    expect(r.status).toBe(201);
    expect(r.body.modo).toBe('directo');
    expect(r.body.mensaje).toContain('saldo pendiente de RD$ 400.00');
    const c = await env.DB.prepare(`SELECT last_reminder_sent_at FROM clients WHERE id = ?1`).bind(cliente).first<any>();
    expect(c.last_reminder_sent_at).toBeGreaterThan(0);

    await pedir(`/client-debts/${d.id}/payments`, { metodo: 'POST', token: cajero, cuerpo: { amount: 400, metodo: 'EFECTIVO' } });
    const saldada = await pedir(`/client-debts/${d.id}/remind`, { metodo: 'POST', token: cajero });
    expect(saldada.body.message).toBe('Esta deuda ya esta saldada. No se puede enviar un recordatorio.');
  });

  it('el cron diario marca vencidas', async () => {
    const v = await ventaCredito(50);
    await env.DB.prepare(`UPDATE client_debts SET due_date = 1000 WHERE sale_id = ?1`).bind(v.id).run();
    const ctx = createExecutionContext();
    await worker.scheduled(createScheduledController({ cron: '0 5 * * *' }), env, ctx);
    await waitOnExecutionContext(ctx);
    expect((await deudaDe(v.id)).status).toBe('VENCIDA');
  });
});

