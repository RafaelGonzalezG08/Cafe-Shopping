import { env } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { crearAdmin, crearUsuario, formProducto, pedir } from './ayuda';

let admin: string;
let cajero: string;

beforeAll(async () => {
  admin = await crearAdmin();
  cajero = await crearUsuario(admin, 'cajero@x.com', 'CAJERO');
});

const crear = (campos: Record<string, string | Blob>, token = admin) =>
  pedir('/products', { metodo: 'POST', token, form: formProducto(campos) });

const png = (bytes: number) => new File([new Uint8Array(bytes).fill(7)], 'foto.webp', { type: 'image/webp' });

describe('productos', () => {
  it('crea con SKU automatico, tallas normalizadas y categoria por la primera palabra', async () => {
    const cat = await pedir('/categories', { metodo: 'POST', token: admin, cuerpo: { nombre: 'Anillo' } });
    expect(cat.status).toBe(201);

    const r = await crear({
      nombre: 'Ánillo solitario',
      precioUnitario: '1500',
      costoUnitario: '600',
      stock: '3',
      material: 'ORO',
      tallas: JSON.stringify([' 7 ', '8', '7', 'S']),
    });
    expect(r.status).toBe(201);
    expect(r.body.sku).toBe('AN-0001');
    expect(r.body.tallas).toEqual(['7', '8', 'S']);
    expect(r.body.categoriaId).toBe(cat.body.id);
    expect(r.body.activo).toBe(true);
    expect(r.body.precioUnitario).toBe(1500);

    const r2 = await crear({ nombre: 'Anillo dos', precioUnitario: '10', stock: '0' });
    expect(r2.body.sku).toBe('AN-0002');
  });

  it('el siguiente SKU sale del mayor numero, no del orden como texto', async () => {
    await crear({ sku: 'CO-002', nombre: 'Collar viejo', precioUnitario: '5', stock: '1' });
    await crear({ sku: 'CO-0003', nombre: 'Collar nuevo', precioUnitario: '5', stock: '1' });
    const r = await crear({ nombre: 'Collar otro', precioUnitario: '5', stock: '1' });
    expect(r.body.sku).toBe('CO-0004');
  });

  it('valida con los mismos mensajes', async () => {
    const r = await crear({ nombre: 'X', precioUnitario: '0', stock: '-1', material: 'COBRE', tallas: JSON.stringify(['a'.repeat(21)]) });
    expect(r.status).toBe(400);
    expect(r.body.message).toEqual(
      expect.arrayContaining(['El precio debe ser mayor a cero.', 'Material invalido.', 'Cada size debe tener entre 1 y 20 caracteres.']),
    );
    const dup = await crear({ sku: 'AN-0001', nombre: 'Repetido', precioUnitario: '5', stock: '1' });
    expect(dup.status).toBe(409);
    expect(dup.body.message).toBe('Ya existe un producto con ese SKU.');
  });

  it('el cajero ve la lista sin costo y no puede crear', async () => {
    const lista = await pedir('/products', { token: cajero });
    expect(lista.status).toBe(200);
    expect(lista.body.length).toBeGreaterThan(0);
    expect(lista.body.every((p: any) => !('costoUnitario' in p))).toBe(true);
    const deAdmin = await pedir('/products', { token: admin });
    expect(deAdmin.body.some((p: any) => p.costoUnitario === 600)).toBe(true);

    const r = await crear({ nombre: 'Prohibido', precioUnitario: '5', stock: '1' }, cajero);
    expect(r.status).toBe(403);
  });

  it('editar solo el stock no reclasifica; cambiar el nombre si', async () => {
    const p = await crear({ nombre: 'Pulsera fina', precioUnitario: '5', stock: '1' });
    expect(p.body.categoriaId).toBeNull();
    await pedir('/categories', { metodo: 'POST', token: admin, cuerpo: { nombre: 'Pulsera' } });
    // Al crear la categoria, las piezas que ya existian entran solas.
    const tras = await pedir(`/products/${p.body.id}`, { token: admin });
    expect(tras.body.categoriaId).not.toBeNull();

    const sinCat = await pedir('/categories', { metodo: 'POST', token: admin, cuerpo: { nombre: 'Arete' } });
    const e1 = await pedir(`/products/${p.body.id}`, { metodo: 'PUT', token: admin, form: formProducto({ stock: '9' }) });
    expect(e1.status).toBe(200);
    expect(e1.body.stock).toBe(9);
    expect(e1.body.categoriaId).toBe(tras.body.categoriaId);
    const e2 = await pedir(`/products/${p.body.id}`, { metodo: 'PUT', token: admin, form: formProducto({ nombre: 'Arete grande' }) });
    expect(e2.body.categoriaId).toBe(sinCat.body.id);
  });

  it('sube la foto a R2 y la sirve solo con token', async () => {
    const p = await crear({ nombre: 'Dije luna', precioUnitario: '5', stock: '1', file: png(100) });
    expect(p.status).toBe(201);
    expect(p.body.imageUrl).toMatch(/^\/uploads\/products\/.+\.webp$/);

    const sin = await pedir(p.body.imageUrl);
    expect(sin.status).toBe(401);
    const con = await pedir(`${p.body.imageUrl}?token=${admin}`);
    expect(con.status).toBe(200);
    expect((con.body as ArrayBuffer).byteLength).toBe(100);

    // Cambiar la foto borra la anterior de R2.
    const anterior = p.body.imageUrl.slice('/uploads/'.length);
    const r = await pedir(`/products/${p.body.id}/photo`, { metodo: 'POST', token: admin, form: formProducto({ file: png(50) }) });
    expect(r.status).toBe(201);
    expect(await env.ARCHIVOS.head(anterior)).toBeNull();

    const noImagen = await pedir(`/products/${p.body.id}/photo`, {
      metodo: 'POST',
      token: admin,
      form: formProducto({ file: new File(['hola'], 'a.txt', { type: 'text/plain' }) }),
    });
    expect(noImagen.status).toBe(400);
    expect(noImagen.body.message).toBe('El archivo debe ser una imagen.');
  });

  it('baja, reactivacion y eliminacion en lote (nunca borra con ventas)', async () => {
    const a = (await crear({ nombre: 'Lote a', precioUnitario: '5', stock: '1' })).body;
    const b = (await crear({ nombre: 'Lote b', precioUnitario: '5', stock: '1' })).body;

    const vacio = await pedir('/products/bulk/baja', { metodo: 'POST', token: admin, cuerpo: { ids: [] } });
    expect(vacio.status).toBe(400);
    expect(vacio.body.message).toBe('Selecciona al menos una pieza.');

    const baja = await pedir('/products/bulk/baja', { metodo: 'POST', token: admin, cuerpo: { ids: [a.id, b.id] } });
    expect(baja.body).toEqual({ actualizados: 2 });
    const activos = await pedir('/products', { token: admin });
    expect(activos.body.some((p: any) => p.id === a.id)).toBe(false);
    const todos = await pedir('/products?all=true', { token: admin });
    expect(todos.body.some((p: any) => p.id === a.id)).toBe(true);

    // b tiene una venta: no se puede borrar de verdad.
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO sales (id, fecha, subtotal, total, metodo_pago, user_id, created_at)
         SELECT 'venta-x', 0, 5, 5, 'EFECTIVO', id, 0 FROM users LIMIT 1`,
      ),
      env.DB.prepare(
        `INSERT INTO sale_items (id, sale_id, product_id, descripcion, cantidad, precio_unitario, total) VALUES ('it-x', 'venta-x', ?1, 'Lote b', 1, 5, 5)`,
      ).bind(b.id),
    ]);
    const elim = await pedir('/products/bulk/eliminar', { metodo: 'POST', token: admin, cuerpo: { ids: [a.id, b.id] } });
    expect(elim.body).toEqual({ eliminados: 1, omitidosPorVentas: 1 });
    expect((await pedir(`/products/${a.id}`, { token: admin })).status).toBe(404);

    const re = await pedir('/products/bulk/reactivar', { metodo: 'POST', token: admin, cuerpo: { ids: [b.id] } });
    expect(re.body).toEqual({ actualizados: 1 });
  });

  it('limpiar duplicados: agrupa por nombre, precio y tamaño de foto; las sin foto van aparte', async () => {
    // Base limpia de piezas activas para que el conteo sea exacto.
    await env.DB.prepare(`UPDATE products SET activo = 0`).run();
    const viejo = (await crear({ nombre: 'Gemelo', precioUnitario: '9', stock: '1', file: png(300) })).body;
    const copia = (await crear({ nombre: 'gemelo ', precioUnitario: '9', stock: '1', file: png(300) })).body;
    await crear({ nombre: 'Gemelo', precioUnitario: '9', stock: '1', file: png(301) }); // otra foto: no es copia
    const sinFoto = (await crear({ nombre: 'Sin foto', precioUnitario: '9', stock: '1' })).body;

    const vista = await pedir('/products/duplicados/vista-previa', { token: admin });
    expect(vista.status).toBe(200);
    expect(vista.body.totalABaja).toBe(2);
    expect(vista.body.grupos).toHaveLength(1);
    expect(vista.body.grupos[0].mantiene.id).toBe(viejo.id);
    expect(vista.body.grupos[0].elimina).toEqual([{ id: copia.id, sku: copia.sku }]);
    expect(vista.body.sinFoto.map((p: any) => p.id)).toEqual([sinFoto.id]);

    const hecho = await pedir('/products/duplicados/limpiar', { metodo: 'POST', token: admin });
    expect(hecho.body).toEqual({ bajaDuplicados: 1, bajaSinFoto: 1 });

    const cajeroNo = await pedir('/products/duplicados/vista-previa', { token: cajero });
    expect(cajeroNo.status).toBe(403);
  });

  it('eliminar duplicados dados de baja borra la foto de R2', async () => {
    await env.DB.prepare(`DELETE FROM sale_items`).run();
    await env.DB.prepare(`UPDATE products SET activo = 1`).run();
    const a = (await crear({ nombre: 'Broche', precioUnitario: '3', stock: '1', file: png(77) })).body;
    const b = (await crear({ nombre: 'Broche', precioUnitario: '3', stock: '1', file: png(77) })).body;
    await pedir('/products/bulk/baja', { metodo: 'POST', token: admin, cuerpo: { ids: [a.id, b.id] } });

    const vista = await pedir('/products/duplicados/vista-previa-eliminar', { token: admin });
    expect(vista.body.grupos.some((g: any) => g.mantiene.id === a.id)).toBe(true);

    const r = await pedir('/products/duplicados/eliminar', { metodo: 'POST', token: admin });
    expect(r.body.eliminados).toBeGreaterThanOrEqual(1);
    expect((await pedir(`/products/${b.id}`, { token: admin })).status).toBe(404);
    expect(await env.ARCHIVOS.head(b.imageUrl.slice('/uploads/'.length))).toBeNull();
    expect((await pedir(`/products/${a.id}`, { token: admin })).status).toBe(200);
  });
});

describe('categorias', () => {
  it('no deja repetir sin importar mayusculas y al borrar deja las piezas sin categoria', async () => {
    const c1 = await pedir('/categories', { metodo: 'POST', token: admin, cuerpo: { nombre: 'Tobillera' } });
    expect(c1.status).toBe(201);
    const rep = await pedir('/categories', { metodo: 'POST', token: admin, cuerpo: { nombre: 'TOBILLERA' } });
    expect(rep.status).toBe(409);
    const vacio = await pedir('/categories', { metodo: 'POST', token: admin, cuerpo: { nombre: '  ' } });
    expect(vacio.status).toBe(400);

    const p = (await crear({ nombre: 'Tobillera plata', precioUnitario: '5', stock: '1' })).body;
    expect(p.categoriaId).toBe(c1.body.id);

    expect((await pedir(`/categories/${c1.body.id}`, { metodo: 'DELETE', token: cajero })).status).toBe(403);
    const del = await pedir(`/categories/${c1.body.id}`, { metodo: 'DELETE', token: admin });
    expect(del.status).toBe(200);
    expect((await pedir(`/products/${p.id}`, { token: admin })).body.categoriaId).toBeNull();
  });
});

describe('reactivar con JSON', () => {
  it('PUT con {activo: true} en JSON reactiva la pieza (boton Reactivar)', async () => {
    const p = (await pedir('/products', { metodo: 'POST', token: admin, form: formProducto({ nombre: 'Reactivable', precioUnitario: '5', stock: '1' }) })).body;
    await pedir(`/products/${p.id}`, { metodo: 'DELETE', token: admin });
    const r = await pedir(`/products/${p.id}`, { metodo: 'PUT', token: admin, cuerpo: { activo: true } });
    expect(r.status).toBe(200);
    expect(r.body.activo).toBe(true);
  });
});

describe('mejorar foto (quitar el fondo)', () => {
  const conImagen = (archivo: File) => {
    const f = new FormData();
    f.append('imagen', archivo);
    return f;
  };

  it('solo un admin, y con una imagen', async () => {
    expect((await pedir('/products/foto-sin-fondo', { metodo: 'POST', token: cajero, form: conImagen(png(50)) })).status).toBe(403);
    const sinFoto = await pedir('/products/foto-sin-fondo', { metodo: 'POST', token: admin, form: new FormData() });
    expect(sinFoto).toMatchObject({ status: 400, body: { message: 'No se recibio la foto.' } });
    const texto = new File(['hola'], 'nota.txt', { type: 'text/plain' });
    const noImagen = await pedir('/products/foto-sin-fondo', { metodo: 'POST', token: admin, form: conImagen(texto) });
    expect(noImagen).toMatchObject({ status: 400, body: { message: 'El archivo no es una imagen.' } });
  });

  it('si el servicio de imagenes falla, responde un error claro (no un 500)', async () => {
    // Bytes que no son imagen de verdad: el servicio (simulado en los tests) no los puede procesar.
    const r = await pedir('/products/foto-sin-fondo', { metodo: 'POST', token: admin, form: conImagen(png(50)) });
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/No se pudo quitar el fondo|no esta disponible/);
  });
});
