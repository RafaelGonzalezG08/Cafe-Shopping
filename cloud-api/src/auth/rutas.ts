import { Hono } from 'hono';
import { sign } from 'hono/jwt';
import bcrypt from 'bcryptjs';
import { guardarEstado } from '../comun/estado';
import { CLAVE_ORIGEN_API } from '../catalogo/servicio';
import type { AppEnv, Env } from '../tipos';
import { EMAIL_USUARIO_VENTAS_WEB, Rol, ROLES } from '../enums';
import { conflicto, noAutorizado, noEncontrado, prohibido } from '../errores';
import { ahora, auditar, iso, nuevoId } from '../db';
import { booleano, email, opcional, texto, unoDe, validar } from '../validar';
import { requiereRol, requiereSesion } from './middleware';
import { describirDispositivo, MotivoCierre, motivoVencimiento, SEGUNDOS_LATIDO } from './sesiones';

/** Vigencia del token (como JWT_EXPIRES_IN=30d del backend); la sesion manda antes. */
const DURACION_TOKEN_S = 30 * 24 * 3600;
const SALT_ROUNDS = 10;

interface FilaSesion {
  id: string;
  dispositivo: string;
  ultimo_latido: number;
  ultima_interaccion: number;
  cerrada_en: number | null;
}

async function cerrar(db: D1Database, sesionId: string, motivo: MotivoCierre) {
  await db
    .prepare(`UPDATE sesiones SET cerrada_en = ?1, motivo_cierre = ?2 WHERE id = ?3 AND cerrada_en IS NULL`)
    .bind(ahora(), motivo, sesionId)
    .run();
}

const vencimiento = (s: FilaSesion) =>
  motivoVencimiento({
    ultimoLatido: new Date(s.ultimo_latido),
    ultimaInteraccion: new Date(s.ultima_interaccion),
    cerradaEn: null,
  });

/** Sesion viva del usuario (o null), cerrando de paso las vencidas. */
async function sesionViva(db: D1Database, userId: string): Promise<FilaSesion | null> {
  const { results } = await db
    .prepare(`SELECT id, dispositivo, ultimo_latido, ultima_interaccion, cerrada_en FROM sesiones WHERE user_id = ?1 AND cerrada_en IS NULL`)
    .bind(userId)
    .all<FilaSesion>();
  let viva: FilaSesion | null = null;
  for (const s of results) {
    const motivo = vencimiento(s);
    if (motivo) await cerrar(db, s.id, motivo);
    else if (!viva || s.ultima_interaccion > viva.ultima_interaccion) viva = s;
  }
  return viva;
}

async function abrirSesion(
  env: Env,
  user: { id: string; email: string; role: string; nombre: string },
  cliente: { userAgent?: string; ip?: string },
) {
  const sid = nuevoId();
  const t = ahora();
  await env.DB.prepare(
    `INSERT INTO sesiones (id, user_id, dispositivo, ip, creada_en, ultimo_latido, ultima_interaccion)
     VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?5)`,
  )
    .bind(sid, user.id, describirDispositivo(cliente.userAgent), cliente.ip ?? null, t)
    .run();
  const accessToken = await sign(
    {
      sub: user.id,
      sid,
      email: user.email,
      role: user.role,
      nombre: user.nombre,
      exp: Math.floor(t / 1000) + DURACION_TOKEN_S,
    },
    env.JWT_SECRET,
    'HS256',
  );
  return {
    accessToken,
    user: { id: user.id, email: user.email, role: user.role, nombre: user.nombre },
    latidoSegundos: SEGUNDOS_LATIDO,
  };
}

const usuariosReales = (db: D1Database) =>
  db.prepare(`SELECT COUNT(*) AS n FROM users WHERE email != ?1`).bind(EMAIL_USUARIO_VENTAS_WEB).first<number>('n');

export const rutasAuth = new Hono<AppEnv>();

rutasAuth.get('/setup-status', async (c) => {
  return c.json({ necesitaConfiguracion: (await usuariosReales(c.env.DB)) === 0 });
});

/**
 * Crea el administrador de una base vacia. En la nube no existe "la propia
 * PC" (el backend de escritorio solo lo permitia desde loopback), asi que se
 * pide el codigo secreto CODIGO_CONFIGURACION: sin el, cualquiera con la
 * direccion podria reclamar el administrador de una instalacion nueva.
 */
rutasAuth.post('/setup', async (c) => {
  const dto = validar<{ nombre: string; email: string; password: string; codigo: string }>(await c.req.json(), {
    nombre: texto(2, 'El nombre debe tener al menos 2 caracteres.'),
    email: email(),
    password: texto(6, 'La contraseña debe tener al menos 6 caracteres.'),
    codigo: texto(1, 'Falta el codigo de configuracion.'),
  });
  if (!c.env.CODIGO_CONFIGURACION || dto.codigo !== c.env.CODIGO_CONFIGURACION) {
    throw prohibido('El codigo de configuracion no es correcto.');
  }
  if (((await usuariosReales(c.env.DB)) ?? 0) > 0) throw conflicto('La aplicacion ya esta configurada. Inicia sesion.');

  const user = { id: nuevoId(), nombre: dto.nombre.trim(), email: dto.email.trim(), role: Rol.ADMIN };
  const t = ahora();
  await c.env.DB.prepare(
    `INSERT INTO users (id, nombre, email, password_hash, role, activo, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6, ?6)`,
  )
    .bind(user.id, user.nombre, user.email, await bcrypt.hash(dto.password, SALT_ROUNDS), user.role, t)
    .run();
  await auditar(c.env.DB, 'User', user.id, 'CREATE', user.id, { ...user, origen: 'configuracion-inicial' });
  // Direccion publica de la API: el cron la usa para armar las fotos del catalogo.
  await guardarEstado(c.env.DB, CLAVE_ORIGEN_API, new URL(c.req.url).origin);
  return c.json(await abrirSesion(c.env, user, cliente(c.req.raw)), 201);
});

/**
 * Una cuenta solo puede estar abierta en un dispositivo: si ya hay una
 * sesion viva, 409 SESION_ACTIVA; con forzar=true se cierra la otra.
 */
rutasAuth.post('/login', async (c) => {
  const dto = validar<{ email: string; password: string; forzar?: boolean }>(await c.req.json(), {
    email: email(),
    password: texto(6, 'La contraseña debe tener al menos 6 caracteres.'),
    forzar: opcional(booleano()),
  });
  const user = await c.env.DB.prepare(
    `SELECT id, email, role, nombre, activo, password_hash FROM users WHERE email = ?1`,
  )
    .bind(dto.email)
    .first<{ id: string; email: string; role: string; nombre: string; activo: number; password_hash: string }>();
  if (!user || !user.activo || !(await bcrypt.compare(dto.password, user.password_hash))) {
    throw noAutorizado('Credenciales invalidas.');
  }

  const otra = await sesionViva(c.env.DB, user.id);
  if (otra) {
    if (!dto.forzar) {
      throw conflicto(`Tu cuenta ya esta abierta en otro dispositivo (${otra.dispositivo}).`, {
        codigo: 'SESION_ACTIVA',
        dispositivo: otra.dispositivo,
        ultimaInteraccion: iso(otra.ultima_interaccion),
      });
    }
    await cerrar(c.env.DB, otra.id, MotivoCierre.OTRO_DISPOSITIVO);
  }
  // Direccion publica de la API: el cron la usa para armar las fotos del catalogo.
  await guardarEstado(c.env.DB, CLAVE_ORIGEN_API, new URL(c.req.url).origin);
  return c.json(await abrirSesion(c.env, user, cliente(c.req.raw)), 201);
});

rutasAuth.post('/latido', requiereSesion, async (c) => {
  const { sesionId } = c.get('usuario');
  const cuerpo = await c.req.json().catch(() => ({}));
  const sesion = await c.env.DB.prepare(`SELECT ultima_interaccion FROM sesiones WHERE id = ?1`)
    .bind(sesionId)
    .first<{ ultima_interaccion: number }>();
  if (!sesion) return c.json({ ok: false }, 201);
  // La hora la manda el dispositivo: se acota a [la que ya habia, ahora]
  // para que un reloj adelantado no extienda la sesion.
  const t = ahora();
  const pedida = Date.parse((cuerpo as { interaccion?: string }).interaccion ?? '');
  const nueva = Number.isFinite(pedida) && pedida > sesion.ultima_interaccion ? Math.min(pedida, t) : sesion.ultima_interaccion;
  await c.env.DB.prepare(`UPDATE sesiones SET ultimo_latido = ?1, ultima_interaccion = ?2 WHERE id = ?3`)
    .bind(t, nueva, sesionId)
    .run();
  return c.json({ ok: true }, 201);
});

rutasAuth.post('/logout', requiereSesion, async (c) => {
  await cerrar(c.env.DB, c.get('usuario').sesionId, MotivoCierre.CERRADA_POR_USUARIO);
  return c.json({ ok: true }, 201);
});

rutasAuth.get('/sesiones', requiereSesion, requiereRol(Rol.ADMIN), async (c) => {
  const db = c.env.DB;
  const abiertas = await db.prepare(`SELECT id, ultimo_latido, ultima_interaccion FROM sesiones WHERE cerrada_en IS NULL`).all<FilaSesion>();
  for (const s of abiertas.results) {
    const motivo = vencimiento(s);
    if (motivo) await cerrar(db, s.id, motivo);
  }
  const { results } = await db
    .prepare(
      `SELECT s.id, s.dispositivo, s.creada_en, s.ultima_interaccion, u.nombre, u.email, u.role
       FROM sesiones s JOIN users u ON u.id = s.user_id
       WHERE s.cerrada_en IS NULL ORDER BY s.ultima_interaccion DESC`,
    )
    .all<{ id: string; dispositivo: string; creada_en: number; ultima_interaccion: number; nombre: string; email: string; role: string }>();
  const actual = c.get('usuario').sesionId;
  return c.json(
    results.map((s) => ({
      id: s.id,
      dispositivo: s.dispositivo,
      creadaEn: iso(s.creada_en),
      ultimaInteraccion: iso(s.ultima_interaccion),
      usuario: { nombre: s.nombre, email: s.email, role: s.role },
      esActual: s.id === actual,
    })),
  );
});

rutasAuth.delete('/sesiones/:id', requiereSesion, requiereRol(Rol.ADMIN), async (c) => {
  const id = c.req.param('id');
  const s = await c.env.DB.prepare(`SELECT user_id, cerrada_en FROM sesiones WHERE id = ?1`)
    .bind(id)
    .first<{ user_id: string; cerrada_en: number | null }>();
  if (!s || s.cerrada_en) throw noEncontrado('Esa sesion ya no esta abierta.');
  await cerrar(c.env.DB, id, MotivoCierre.ADMIN);
  await auditar(c.env.DB, 'Sesion', id, 'UPDATE', c.get('usuario').userId, { accion: 'cerrar-sesion', usuario: s.user_id });
  return c.json({ ok: true });
});

/** Crear un usuario (solo ADMIN). No inicia sesion con el. */
rutasAuth.post('/register', requiereSesion, requiereRol(Rol.ADMIN), async (c) => {
  const dto = validar<{ nombre: string; email: string; password: string; role?: string }>(await c.req.json(), {
    nombre: texto(2, 'nombre must be longer than or equal to 2 characters'),
    email: email(),
    password: texto(6, 'La contraseña debe tener al menos 6 caracteres.'),
    role: opcional(unoDe(ROLES, 'Rol invalido. Usa ADMIN, CAJERO o CONTABILIDAD.')),
  });
  const existe = await c.env.DB.prepare(`SELECT 1 FROM users WHERE email = ?1`).bind(dto.email).first();
  if (existe) throw conflicto('Ya existe un usuario con ese correo.');
  const user = { id: nuevoId(), nombre: dto.nombre, email: dto.email, role: dto.role ?? Rol.CAJERO };
  const t = ahora();
  await c.env.DB.prepare(
    `INSERT INTO users (id, nombre, email, password_hash, role, activo, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6, ?6)`,
  )
    .bind(user.id, user.nombre, user.email, await bcrypt.hash(dto.password, SALT_ROUNDS), user.role, t)
    .run();
  await auditar(c.env.DB, 'User', user.id, 'CREATE', c.get('usuario').userId, user);
  return c.json({ user }, 201);
});

function cliente(req: Request) {
  return { userAgent: req.headers.get('user-agent') ?? undefined, ip: req.headers.get('cf-connecting-ip') ?? undefined };
}
