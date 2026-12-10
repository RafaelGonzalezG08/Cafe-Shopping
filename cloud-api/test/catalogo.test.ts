import { env, SELF } from 'cloudflare:test';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { crearAdmin, crearUsuario, formProducto, pedir } from './ayuda';
import { CLAVE_ENTRADA, regenerarSiCambio } from '../src/catalogo/servicio';

let admin: string;
let cajero: string;
let foto: string;

beforeAll(async () => {
  admin = await crearAdmin();
  cajero = await crearUsuario(admin, 'cajero@x.com', 'CAJERO');
  const p = await pedir('/products', {
    metodo: 'POST',
    token: admin,
    form: formProducto({ nombre: 'Anillo luna', precioUnitario: '1500', costoUnitario: '777', stock: '2', file: new File([new Uint8Array(30)], 'a.webp', { type: 'image/webp' }) }),
  });
  foto = p.body.imageUrl;
  await pedir('/products', { metodo: 'POST', token: admin, form: formProducto({ nombre: 'Sin foto', precioUnitario: '10', stock: '1' }) });
  await pedir('/products', { metodo: 'POST', token: admin, form: formProducto({ nombre: 'Agotado', precioUnitario: '10', stock: '0', file: new File([new Uint8Array(3)], 'b.webp', { type: 'image/webp' }) }) });
});
afterEach(() => vi.restoreAllMocks());

/** Cloudflare Pages falso: guarda el HTML subido y cuenta despliegues. */
function pagesFalso() {
  const estado = { html: '', despliegues: 0 };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (entrada, init) => {
    const url = String(entrada);
    if (url.endsWith('/upload-token')) return Response.json({ result: { jwt: 'jwt' } });
    if (url.endsWith('/check-missing')) return Response.json({ result: JSON.parse(String(init?.body)).hashes });
    if (url.endsWith('/assets/upload')) {
      const [archivo] = JSON.parse(String(init?.body));
      estado.html = new TextDecoder().decode(Uint8Array.from(atob(archivo.value), (ch) => ch.charCodeAt(0)));
      return Response.json({ success: true });
    }
    if (url.endsWith('/upsert-hashes')) return Response.json({ success: true });
    if (url.endsWith('/deployments')) {
      estado.despliegues += 1;
      return Response.json({ result: { url: 'https://abc.mi-catalogo.pages.dev' } });
    }
    throw new Error(`fetch inesperado: ${url}`);
  });
  return estado;
}

describe('catalogo', () => {
  it('solo ADMIN, y pide el telefono de WhatsApp', async () => {
    expect((await pedir('/catalogo/generar', { metodo: 'POST', token: cajero })).status).toBe(403);
    const r = await pedir('/catalogo/generar', { metodo: 'POST', token: admin });
    expect(r.body).toMatchObject({ ok: false });
    expect(r.body.error).toContain('Falta el telefono de WhatsApp');
  });

  it('sin Cloudflare configurado genera igual y lo dice', async () => {
    await pedir('/settings/business-profile', { metodo: 'PUT', token: admin, cuerpo: { nombre: 'Joyeria Rosa', tasaImpuesto: 0.18, telefonoWhatsapp: '18095550000' } });
    const r = await pedir('/catalogo/generar', { metodo: 'POST', token: admin });
    expect(r.body).toEqual({ ok: true, productos: 1, excluidasSinFoto: 1, excluidasSinPrecio: 0, cloudflare: 'sin-configurar' });
  });

  it('publica solo el index.html, con fotos desde la API y sin el costo', async () => {
    await pedir('/settings/business-profile', {
      metodo: 'PUT',
      token: admin,
      cuerpo: { nombre: 'Joyeria Rosa', tasaImpuesto: 0.18, telefonoWhatsapp: '18095550000', cloudflareApiToken: 't', cloudflareAccountId: 'a', cloudflarePagesProject: 'mi-catalogo' },
    });
    const pages = pagesFalso();
    const r = await pedir('/catalogo/generar', { metodo: 'POST', token: admin });
    expect(r.body).toMatchObject({ ok: true, cloudflare: 'publicado', cloudflareUrl: 'https://abc.mi-catalogo.pages.dev' });
    expect(pages.html).toContain('Anillo luna');
    expect(pages.html).toContain(`https://api.test/catalogo/fotos/${foto.slice('/uploads/'.length)}`);
    expect(pages.html).not.toContain('Agotado');
    expect(pages.html).not.toContain('777');
  });

  it('la foto del catalogo es publica; las facturas no', async () => {
    const f = await SELF.fetch(`https://api.test/catalogo/fotos/${foto.slice('/uploads/'.length)}`);
    expect(f.status).toBe(200);
    expect(f.headers.get('cache-control')).toContain('immutable');
    await env.ARCHIVOS.put('invoices/FAC-1.png', new Uint8Array([1]));
    expect((await SELF.fetch('https://api.test/catalogo/fotos/invoices/FAC-1.png')).status).toBe(404);
    expect((await SELF.fetch('https://api.test/catalogo/fotos/products/../invoices/FAC-1.png')).status).toBe(404);
  });

  it('el cron republica solo cuando algo cambio', async () => {
    const pages = pagesFalso();
    await regenerarSiCambio(env); // primera vez: guarda la huella de entrada
    const antes = pages.despliegues;
    expect(await regenerarSiCambio(env)).toBeNull();
    expect(pages.despliegues).toBe(antes);

    // Vender la ultima pieza la saca del catalogo.
    const [p] = (await pedir('/products', { token: admin })).body.filter((x: any) => x.nombre === 'Anillo luna');
    await pedir('/products', { metodo: 'POST', token: admin, form: formProducto({ nombre: 'Collar sol', precioUnitario: '900', stock: '1', file: new File([new Uint8Array(5)], 'c.webp', { type: 'image/webp' }) }) });
    await pedir('/sales', { metodo: 'POST', token: cajero, cuerpo: { metodoPago: 'EFECTIVO', items: [{ productId: p.id, descripcion: 'x', cantidad: 2, precioUnitario: 1500 }] } });
    const r = await regenerarSiCambio(env);
    expect(r).toMatchObject({ ok: true, cloudflare: 'publicado', productos: 1 });
    expect(pages.html).toContain('Collar sol');
    expect(pages.html).not.toContain('Anillo luna');
  });

  it('un diseño nuevo del catalogo (misma data, otra plantilla) se republica solo', async () => {
    pagesFalso();
    await regenerarSiCambio(env);
    expect(await regenerarSiCambio(env)).toBeNull();
    // Simula la huella que quedo guardada con la plantilla anterior: misma
    // data, otro codigo de plantilla.
    await env.DB.prepare(`UPDATE estado_sistema SET valor = 'huella-de-la-plantilla-vieja' WHERE clave = ?1`)
      .bind(CLAVE_ENTRADA)
      .run();
    expect(await regenerarSiCambio(env)).toMatchObject({ ok: true });
  });

  it('si Cloudflare falla, el proximo ciclo lo reintenta', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 500 }));
    await pedir('/products', { metodo: 'POST', token: admin, form: formProducto({ nombre: 'Dije', precioUnitario: '50', stock: '1', file: new File([new Uint8Array(4)], 'd.webp', { type: 'image/webp' }) }) });
    expect(await regenerarSiCambio(env)).toMatchObject({ cloudflare: 'error' });
    vi.restoreAllMocks();
    const pages = pagesFalso();
    expect(await regenerarSiCambio(env)).toMatchObject({ cloudflare: 'publicado' });
    expect(pages.html).toContain('Dije');
  });
});

describe('categorias en el catalogo', () => {
  it('portada: subir, reemplazar (borra la vieja), quitar; publica y solo ADMIN', async () => {
    const cat = (await pedir('/categories', { metodo: 'POST', token: admin, cuerpo: { nombre: 'Anillo' } })).body;
    const subir = (n: number, token = admin) =>
      pedir(`/categories/${cat.id}/portada`, { metodo: 'POST', token, form: formProducto({ file: new File([new Uint8Array(n)], 'p.webp', { type: 'image/webp' }) }) });

    expect((await subir(10, cajero)).status).toBe(403);
    const a = await subir(10);
    expect(a.status).toBe(201);
    expect(a.body.portadaUrl).toMatch(/^\/uploads\/categorias\/.+\.webp$/);
    const clave = a.body.portadaUrl.slice('/uploads/'.length);
    // Publica (sin token), como las fotos de producto.
    expect((await SELF.fetch(`https://api.test/catalogo/fotos/${clave}`)).status).toBe(200);

    const b = await subir(20);
    expect(await env.ARCHIVOS.head(clave)).toBeNull();
    const lista = await pedir('/categories', { token: cajero });
    expect(lista.body.find((c: any) => c.id === cat.id).portadaUrl).toBe(b.body.portadaUrl);

    const q = await pedir(`/categories/${cat.id}/portada`, { metodo: 'DELETE', token: admin });
    expect(q.body).toEqual({ id: cat.id, portadaUrl: null });
    expect(await env.ARCHIVOS.head(b.body.portadaUrl.slice('/uploads/'.length))).toBeNull();
  });

  it('el catalogo trae las categorias con portada (o la foto de su primera pieza) y cuantas piezas', async () => {
    await pedir('/products', { metodo: 'POST', token: admin, form: formProducto({ nombre: 'Anillo estrella', precioUnitario: '700', stock: '3', file: new File([new Uint8Array(9)], 'e.webp', { type: 'image/webp' }) }) });
    const cats = (await pedir('/categories', { token: admin })).body;
    const anillo = cats.find((c: any) => c.nombre === 'Anillo');
    const pages = pagesFalso();
    await pedir('/catalogo/generar', { metodo: 'POST', token: admin });
    const datos = JSON.parse(pages.html.match(/const DATOS = (\{.*?\});\n/s)![1]);
    const cAnillo = datos.categorias.find((c: any) => c.nombre === 'Anillo');
    expect(cAnillo.cantidad).toBe(1);
    // Sin portada propia: la de su primera pieza.
    expect(cAnillo.portada).toMatch(/^https:\/\/api\.test\/catalogo\/fotos\/products\//);

    // Con portada propia, la huella de entrada cambia y el cron republica.
    vi.restoreAllMocks();
    const pages2 = pagesFalso();
    await regenerarSiCambio(env);
    await pedir(`/categories/${anillo.id}/portada`, { metodo: 'POST', token: admin, form: formProducto({ file: new File([new Uint8Array(5)], 'p.webp', { type: 'image/webp' }) }) });
    const r = await regenerarSiCambio(env);
    expect(r).toMatchObject({ cloudflare: 'publicado' });
    const datos2 = JSON.parse(pages2.html.match(/const DATOS = (\{.*?\});\n/s)![1]);
    expect(datos2.categorias.find((c: any) => c.nombre === 'Anillo').portada).toMatch(/\/catalogo\/fotos\/categorias\//);
    // El buscador ya no filtra con cada letra.
    expect(pages2.html).not.toContain("getElementById('buscar').oninput = (e) => {\n  filtros.texto");
    expect(pages2.html).toContain('id="formBuscar"');
  });
});
