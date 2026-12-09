import { env, SELF } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';

const PC = 'Mozilla/5.0 (Windows NT 10.0) AppleWebKit Electron/31.7.7 Chrome/126';
const CEL = 'Mozilla/5.0 (Linux; Android 14; RMX3710; wv) AppleWebKit Chrome/120 Mobile';

async function pedir(
  ruta: string,
  { metodo = 'GET', token, cuerpo, ua }: { metodo?: string; token?: string; cuerpo?: unknown; ua?: string } = {},
) {
  const r = await SELF.fetch(`https://api.test/api${ruta}`, {
    method: metodo,
    headers: {
      'content-type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(ua ? { 'user-agent': ua } : {}),
    },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
  });
  return { status: r.status, body: (await r.json()) as any };
}

let admin: string;

beforeAll(async () => {
  const setup = await pedir('/auth/setup', {
    metodo: 'POST',
    ua: PC,
    cuerpo: { nombre: 'Dueña', email: 'duena@x.com', password: 'clave123', codigo: 'codigo-de-prueba' },
  });
  expect(setup.status).toBe(201);
  admin = setup.body.accessToken;
});

describe('primer arranque', () => {
  it('la base nueva trae el usuario de ventas web y el perfil del negocio', async () => {
    const n = await env.DB.prepare(`SELECT COUNT(*) n FROM users WHERE email = 'ventas-web@cafeshopping.local'`).first('n');
    expect(n).toBe(1);
    expect(await env.DB.prepare(`SELECT COUNT(*) n FROM business_profile`).first('n')).toBe(1);
  });

  it('ya configurada no vuelve a pedirlo ni permite otro setup', async () => {
    expect((await pedir('/auth/setup-status')).body.necesitaConfiguracion).toBe(false);
    const otra = await pedir('/auth/setup', {
      metodo: 'POST',
      cuerpo: { nombre: 'Intruso', email: 'i@x.com', password: 'secreto1', codigo: 'codigo-de-prueba' },
    });
    expect(otra.status).toBe(409);
  });

  it('sin el codigo correcto no se puede configurar', async () => {
    const r = await pedir('/auth/setup', {
      metodo: 'POST',
      cuerpo: { nombre: 'Intruso', email: 'i@x.com', password: 'secreto1', codigo: 'otro' },
    });
    expect(r.status).toBe(403);
  });

  it('valida los datos con los mismos mensajes', async () => {
    const r = await pedir('/auth/setup', {
      metodo: 'POST',
      cuerpo: { nombre: 'A', email: 'no-es-correo', password: '123', codigo: 'x' },
    });
    expect(r.status).toBe(400);
    expect(r.body.message).toContain('Debes ingresar un correo valido.');
  });
});

describe('sesiones', () => {
  it('credenciales invalidas: 401', async () => {
    const r = await pedir('/auth/login', { metodo: 'POST', cuerpo: { email: 'duena@x.com', password: 'mala123' } });
    expect(r.status).toBe(401);
    expect(r.body.message).toBe('Credenciales invalidas.');
  });

  it('sin token: 401; rol sin permiso: 403', async () => {
    expect((await pedir('/users')).status).toBe(401);
    await pedir('/auth/register', {
      metodo: 'POST',
      token: admin,
      cuerpo: { nombre: 'Contadora', email: 'conta@x.com', password: 'conta123', role: 'CONTABILIDAD' },
    });
    const conta = await pedir('/auth/login', { metodo: 'POST', cuerpo: { email: 'conta@x.com', password: 'conta123' } });
    const r = await pedir('/users', { token: conta.body.accessToken });
    expect(r.status).toBe(403);
    expect(r.body.message).toBe('Tu rol (CONTABILIDAD) no tiene permiso para esta accion.');
  });

  it('una sola sesion por cuenta: bloquea, forzar, latido, inactividad, logout y cierre por admin', async () => {
    const crear = await pedir('/auth/register', {
      metodo: 'POST',
      token: admin,
      cuerpo: { nombre: 'Cajera', email: 'cajera@x.com', password: 'cajera123', role: 'CAJERO' },
    });
    expect(crear.status).toBe(201);
    expect(crear.body.accessToken).toBeUndefined();

    const entrar = (ua: string, forzar?: boolean) =>
      pedir('/auth/login', {
        metodo: 'POST',
        ua,
        cuerpo: { email: 'cajera@x.com', password: 'cajera123', ...(forzar ? { forzar } : {}) },
      });
    const usar = (token: string) => pedir('/auth/sesiones', { token: admin }).then(() => pedir('/users/me/password', {
      metodo: 'PATCH',
      token,
      cuerpo: { passwordActual: 'x', passwordNueva: 'yyyyyy' },
    }));

    const enPc = await entrar(PC);
    expect(enPc.status).toBe(201);

    const bloqueado = await entrar(CEL);
    expect(bloqueado.status).toBe(409);
    expect(bloqueado.body.detalle).toMatchObject({ codigo: 'SESION_ACTIVA', dispositivo: 'Computadora (app de escritorio)' });

    const conectados = await pedir('/auth/sesiones', { token: admin });
    expect(conectados.body.map((s: any) => s.usuario.email)).toContain('cajera@x.com');
    expect(conectados.body.find((s: any) => s.usuario.email === 'duena@x.com').esActual).toBe(true);

    const enCel = await entrar(CEL, true);
    expect(enCel.status).toBe(201);
    // La sesion vieja de la PC ya no vale (403 de clave incorrecta = la sesion SI vale).
    const fuera = await usar(enPc.body.accessToken);
    expect(fuera.status).toBe(401);
    expect(fuera.body.detalle).toMatchObject({ codigo: 'SESION_CERRADA', motivo: 'OTRO_DISPOSITIVO' });
    expect((await usar(enCel.body.accessToken)).status).toBe(403);

    expect((await pedir('/auth/latido', { metodo: 'POST', token: enCel.body.accessToken, cuerpo: {} })).status).toBe(201);

    // 31 min sin tocar la app: vence sola y no bloquea volver a entrar.
    await env.DB.prepare(
      `UPDATE sesiones SET ultima_interaccion = ?1 WHERE cerrada_en IS NULL
       AND user_id = (SELECT id FROM users WHERE email = 'cajera@x.com')`,
    )
      .bind(Date.now() - 31 * 60_000)
      .run();
    const vencida = await usar(enCel.body.accessToken);
    expect(vencida.status).toBe(401);
    expect(vencida.body.detalle.motivo).toBe('INACTIVIDAD');

    const otraVez = await entrar(CEL);
    expect(otraVez.status).toBe(201);
    expect((await pedir('/auth/logout', { metodo: 'POST', token: otraVez.body.accessToken })).status).toBe(201);
    expect((await usar(otraVez.body.accessToken)).status).toBe(401);

    const t3 = (await entrar(PC)).body.accessToken;
    const sid = (await pedir('/auth/sesiones', { token: admin })).body.find((s: any) => s.usuario.email === 'cajera@x.com').id;
    expect((await pedir(`/auth/sesiones/${sid}`, { metodo: 'DELETE', token: admin })).status).toBe(200);
    const echada = await usar(t3);
    expect(echada.status).toBe(401);
    expect(echada.body.detalle.motivo).toBe('ADMIN');
  });
});

describe('usuarios', () => {
  it('lista con fechas ISO y booleanos reales', async () => {
    const r = await pedir('/users', { token: admin });
    const duena = r.body.find((u: any) => u.email === 'duena@x.com');
    expect(duena).toMatchObject({ role: 'ADMIN', activo: true });
    expect(duena.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(duena.passwordHash).toBeUndefined();
  });

  it('no se puede desactivar a uno mismo ni al unico admin', async () => {
    const { body: usuarios } = await pedir('/users', { token: admin });
    const yo = usuarios.find((u: any) => u.email === 'duena@x.com');
    const r = await pedir(`/users/${yo.id}/activo`, { metodo: 'PATCH', token: admin, cuerpo: { activo: false } });
    expect(r.status).toBe(400);
    expect(r.body.message).toBe('No puedes desactivar tu propia cuenta.');
  });

  it('desactivar a alguien corta su sesion al instante', async () => {
    await pedir('/auth/register', {
      metodo: 'POST',
      token: admin,
      cuerpo: { nombre: 'Temporal', email: 'temp@x.com', password: 'temp123' },
    });
    const t = (await pedir('/auth/login', { metodo: 'POST', cuerpo: { email: 'temp@x.com', password: 'temp123' } })).body
      .accessToken;
    const { body: usuarios } = await pedir('/users', { token: admin });
    const temp = usuarios.find((u: any) => u.email === 'temp@x.com');
    const r = await pedir(`/users/${temp.id}/activo`, { metodo: 'PATCH', token: admin, cuerpo: { activo: false } });
    expect(r.body).toMatchObject({ activo: false });
    expect((await pedir('/auth/latido', { metodo: 'POST', token: t, cuerpo: {} })).status).toBe(401);
  });

  it('cambiar la propia clave pide la actual', async () => {
    const mal = await pedir('/users/me/password', {
      metodo: 'PATCH',
      token: admin,
      cuerpo: { passwordActual: 'mala', passwordNueva: 'nueva123' },
    });
    expect(mal.status).toBe(403);
    const bien = await pedir('/users/me/password', {
      metodo: 'PATCH',
      token: admin,
      cuerpo: { passwordActual: 'clave123', passwordNueva: 'nueva123' },
    });
    expect(bien.status).toBe(200);
  });
});
