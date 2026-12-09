import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { crearAdmin, crearUsuario, pedir } from './ayuda';

let admin: string;
let cajero: string;
beforeAll(async () => {
  admin = await crearAdmin();
  cajero = await crearUsuario(admin, 'cajero@x.com', 'CAJERO');
});

const crear = (cuerpo: Record<string, unknown>, token = cajero) => pedir('/clients', { metodo: 'POST', token, cuerpo });

describe('clientes', () => {
  it('crea, valida y trata "" como no enviado', async () => {
    const r = await crear({ nombre: 'Juan Carlos Perez', telefono: '+18095551234', email: '', direccion: '  ' });
    expect(r.status).toBe(201);
    expect(r.body.email).toBeNull();
    expect(r.body.direccion).toBeNull();

    const mal = await crear({ nombre: 'J', telefono: '123', email: 'no-es-correo' });
    expect(mal.status).toBe(400);
    expect(mal.body.message).toEqual([
      'El nombre debe tener al menos 2 caracteres.',
      'Ingresa un telefono valido (incluye codigo de pais).',
      'El correo no es valido.',
    ]);
  });

  it('busca por palabras sueltas en cualquier orden y suma la deuda pendiente', async () => {
    const ana = (await crear({ nombre: 'Ana Maria Lopez', telefono: '8091110000', email: 'ana@correo.com' })).body;
    await crear({ nombre: '50% Descuento', telefono: '8092220000' });
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO client_debts (id, client_id, amount_total, amount_paid, status, created_at, updated_at) VALUES
         ('d1', ?1, 1000, 250, 'PARCIAL', 0, 0), ('d2', ?1, 500, 500, 'PAGADA', 0, 0), ('d3', ?1, 300, 0, 'VENCIDA', 0, 0)`,
      ).bind(ana.id),
    ]);

    const r = await pedir('/clients?search=lopez%20ana', { token: cajero });
    expect(r.body).toHaveLength(1);
    expect(r.body[0].deudaPendiente).toBe(1050);
    expect(r.body[0].createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect((await pedir('/clients?search=correo.com', { token: cajero })).body).toHaveLength(1);
    // % y _ se buscan literales, no como comodines.
    expect((await pedir('/clients?search=%25', { token: cajero })).body.map((c: any) => c.nombre)).toEqual(['50% Descuento']);
    const todos = await pedir('/clients', { token: cajero });
    expect(todos.body.map((c: any) => c.nombre)).toEqual(['50% Descuento', 'Ana Maria Lopez', 'Juan Carlos Perez']);
  });

  it('detalle con deudas y ventas; editar parcial', async () => {
    const lista = await pedir('/clients?search=ana', { token: cajero });
    const id = lista.body[0].id;
    const d = await pedir(`/clients/${id}`, { token: cajero });
    expect(d.body.debts).toHaveLength(3);
    expect(d.body.debts[0]).toHaveProperty('sale', null);
    expect(d.body.sales).toEqual([]);

    const e = await pedir(`/clients/${id}`, { metodo: 'PUT', token: cajero, cuerpo: { notas: 'Prefiere oro' } });
    expect(e.status).toBe(200);
    expect(e.body.notas).toBe('Prefiere oro');
    expect(e.body.nombre).toBe('Ana Maria Lopez');
    expect((await pedir('/clients/no-existe', { token: cajero })).status).toBe(404);
  });

  it('borrar: solo ADMIN y nunca con historial', async () => {
    const lista = (await pedir('/clients', { token: admin })).body;
    const ana = lista.find((c: any) => c.nombre.startsWith('Ana'));
    const juan = lista.find((c: any) => c.nombre.startsWith('Juan'));
    expect((await pedir(`/clients/${juan.id}`, { metodo: 'DELETE', token: cajero })).status).toBe(403);

    const no = await pedir(`/clients/${ana.id}`, { metodo: 'DELETE', token: admin });
    expect(no.status).toBe(400);
    expect(no.body.message).toContain('(0 venta(s) y 3 deuda(s))');

    const lote = await pedir('/clients/bulk/eliminar', { metodo: 'POST', token: admin, cuerpo: { ids: [ana.id, juan.id, 'fantasma'] } });
    expect(lote.body).toEqual({ eliminados: 1, omitidos: [{ id: ana.id, nombre: ana.nombre, motivo: 'tiene 0 venta(s) y 3 deuda(s)' }] });
    expect((await pedir(`/clients/${juan.id}`, { token: admin })).status).toBe(404);
  });
});
