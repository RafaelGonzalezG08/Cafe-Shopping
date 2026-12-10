// Fase 3: sube a R2 las fotos, el logo y las facturas que usa la base.
//
//   node scripts/subir-archivos.mjs <copia.db> <carpeta uploads de la PC>
//
// Solo los archivos que alguna fila referencia (products.image_url,
// invoices.png_url, business_profile.logo_url), con la MISMA clave que tenian
// en uploads/: asi las URL "/uploads/..." de la base siguen sirviendo. Se puede
// volver a correr: sobrescribe con el mismo contenido.
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const [origen, uploads] = process.argv.slice(2);
const BUCKET = 'cafe-shopping-archivos';
const A_LA_VEZ = 8;
const TIPOS = { webp: 'image/webp', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml' };

const db = new DatabaseSync(origen, { readOnly: true });
const urls = db
  .prepare(
    `SELECT image_url AS u FROM products WHERE image_url IS NOT NULL
     UNION SELECT png_url FROM invoices WHERE png_url IS NOT NULL
     UNION SELECT logo_url FROM business_profile WHERE logo_url IS NOT NULL`,
  )
  .all()
  .map((r) => r.u);

const claves = [...new Set(urls.map((u) => u.slice(u.indexOf('/uploads/') + '/uploads/'.length).split('?')[0]))];
const faltan = claves.filter((k) => !fs.existsSync(path.join(uploads, k)));
const aSubir = claves.filter((k) => !faltan.includes(k));
console.log(`${claves.length} referenciados, ${aSubir.length} a subir, ${faltan.length} sin archivo en la PC`);
if (faltan.length) console.log('Sin archivo:', faltan.join(', '));

function subir(clave) {
  const tipo = TIPOS[path.extname(clave).slice(1).toLowerCase()] ?? 'application/octet-stream';
  return new Promise((ok) => {
    const p = spawn(
      'npx',
      ['wrangler', 'r2', 'object', 'put', `${BUCKET}/${clave}`, '--file', path.join(uploads, clave), '--content-type', tipo, '--remote'],
      { shell: true, stdio: ['ignore', 'ignore', 'pipe'] },
    );
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('close', (codigo) => ok(codigo === 0 ? null : `${clave}: ${err.trim().split('\n').pop()}`));
  });
}

const errores = [];
let hechos = 0;
const cola = [...aSubir];
await Promise.all(
  Array.from({ length: A_LA_VEZ }, async () => {
    while (cola.length) {
      const e = await subir(cola.shift());
      if (e) errores.push(e);
      if (++hechos % 50 === 0) console.log(`${hechos}/${aSubir.length}`);
    }
  }),
);
console.log(`Listo: ${hechos - errores.length} subidos, ${errores.length} con error`);
for (const e of errores) console.log('ERROR', e);
