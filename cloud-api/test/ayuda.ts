import { SELF } from 'cloudflare:test';

export const PC = 'Mozilla/5.0 (Windows NT 10.0) AppleWebKit Electron/31.7.7 Chrome/126';
export const CEL = 'Mozilla/5.0 (Linux; Android 14; RMX3710; wv) AppleWebKit Chrome/120 Mobile';

export interface Respuesta {
  status: number;
  body: any;
}

export async function pedir(
  ruta: string,
  {
    metodo = 'GET',
    token,
    cuerpo,
    form,
    ua,
  }: { metodo?: string; token?: string; cuerpo?: unknown; form?: FormData; ua?: string } = {},
): Promise<Respuesta> {
  const r = await SELF.fetch(`https://api.test${ruta.startsWith('/uploads') ? '' : '/api'}${ruta}`, {
    method: metodo,
    headers: {
      ...(form ? {} : { 'content-type': 'application/json' }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(ua ? { 'user-agent': ua } : {}),
    },
    body: form ?? (cuerpo === undefined ? undefined : JSON.stringify(cuerpo)),
  });
  const tipo = r.headers.get('content-type') ?? '';
  return { status: r.status, body: tipo.includes('json') ? await r.json() : await r.arrayBuffer() };
}

/** Crea el administrador de la base de prueba (cada archivo de test tiene su propia D1). */
export async function crearAdmin(): Promise<string> {
  const r = await pedir('/auth/setup', {
    metodo: 'POST',
    ua: PC,
    cuerpo: { nombre: 'Dueña', email: 'duena@x.com', password: 'clave123', codigo: 'codigo-de-prueba' },
  });
  if (r.status !== 201) throw new Error(`setup fallo: ${JSON.stringify(r.body)}`);
  return r.body.accessToken;
}

/** Crea un usuario con ese rol y devuelve su token. */
export async function crearUsuario(admin: string, email: string, role: 'CAJERO' | 'CONTABILIDAD' | 'ADMIN'): Promise<string> {
  await pedir('/auth/register', { metodo: 'POST', token: admin, cuerpo: { nombre: email, email, password: 'clave123', role } });
  const r = await pedir('/auth/login', { metodo: 'POST', cuerpo: { email, password: 'clave123' } });
  return r.body.accessToken;
}

export function formProducto(campos: Record<string, string | Blob>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(campos)) f.append(k, v);
  return f;
}
