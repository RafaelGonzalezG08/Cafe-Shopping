// Fase 3: copia los datos reales de la app de escritorio a la nube (D1).
//
//   node scripts/migrar-datos.mjs <ruta a la COPIA de cafe-shopping.db> <salida.sql> [--cambio]
//
// --cambio: el dia que el negocio se pasa a la nube. Copia TAMBIEN el relevo
// de pedidos y Cloudflare Pages del perfil, para que desde ese momento la
// nube traiga los pedidos del catalogo y lo publique. Sin el flag se dejan
// vacios (modo prueba: la PC sigue recibiendo los pedidos).
//
// Solo LEE la base indicada (abierta en modo lectura): trabajar siempre sobre
// una copia, nunca sobre el archivo que la app esta usando.
//
// El .sql generado BORRA primero todo lo de la nube y luego inserta: se puede
// correr las veces que haga falta (por ejemplo, una ultima vez justo antes de
// pasarse a la nube, con los datos mas frescos de la PC).
//
// Decisiones:
//  - Se copia todo salvo _prisma_migrations y sesiones (cada quien vuelve a
//    entrar en la nube).
//  - business_profile: solo la fila que usa la app (la primera); la otra que
//    pudiera haber es una "default" vacia de una migracion vieja. Y SIN el
//    relevo ni Cloudflare Pages: si no, la nube empezaria a sacar del relevo
//    los pedidos del catalogo y a republicarlo mientras el negocio todavia
//    trabaja en la PC. Se vuelven a poner el dia del cambio.
//  - invoices.pdf_url en NULL: los PDF ya no se usan.
//  - Fechas guardadas como texto (filas insertadas por SQL a mano en alguna
//    migracion) se pasan a milisegundos, como las guarda Prisma.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [origen, salida] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const esCambio = process.argv.includes('--cambio');
if (!origen || !salida) {
  console.error('Uso: node scripts/migrar-datos.mjs <copia.db> <salida.sql>');
  process.exit(1);
}

const real = new DatabaseSync(origen, { readOnly: true });

// Esquema de la nube: se arma en memoria con las mismas migraciones de D1.
const dirMig = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const nube = new DatabaseSync(':memory:');
for (const f of fs.readdirSync(dirMig).filter((f) => f.endsWith('.sql')).sort()) {
  nube.exec(fs.readFileSync(path.join(dirMig, f), 'utf8'));
}

// Orden de insercion respetando las llaves foraneas (se borra al reves).
const ORDEN = [
  'users',
  'business_profile',
  'categories',
  'products',
  'clients',
  'sales',
  'sale_items',
  'invoices',
  'payments',
  'client_debts',
  'orders',
  'expenses',
  'web_orders',
  'audit_logs',
];
const OMITIDAS = new Set(['_prisma_migrations', 'sesiones', 'estado_sistema']);

const tablasReal = real.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all().map((r) => r.name);
const sinDestino = tablasReal.filter((t) => !ORDEN.includes(t) && !OMITIDAS.has(t));
if (sinDestino.length) throw new Error(`Tablas de la PC sin lugar en la migracion: ${sinDestino.join(', ')}`);

const columnas = (db, t) => db.prepare(`PRAGMA table_info("${t}")`).all();

function valorSql(v, esFecha) {
  if (v === null || v === undefined) return 'NULL';
  if (esFecha && typeof v === 'string') {
    // "2026-09-05 12:01:00" (CURRENT_TIMESTAMP, UTC) o ISO -> milisegundos.
    const ms = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(v) ? v : `${v.replace(' ', 'T')}Z`);
    if (Number.isNaN(ms)) throw new Error(`Fecha ilegible: ${v}`);
    return String(ms);
  }
  if (typeof v === 'number' || typeof v === 'bigint') return String(v);
  if (typeof v === 'string') return `'${v.replace(/'/g, "''")}'`;
  throw new Error(`Valor no soportado: ${typeof v}`);
}

const lineas = [
  '-- Generado por scripts/migrar-datos.mjs. Borra todo lo de la nube y copia los datos de la PC.',
  'PRAGMA defer_foreign_keys = ON;',
];
for (const t of [...ORDEN].reverse()) lineas.push(`DELETE FROM "${t}";`);
lineas.push(`DELETE FROM "sesiones";`, `DELETE FROM "estado_sistema";`);

const resumen = {};
for (const t of ORDEN) {
  if (!tablasReal.includes(t)) {
    resumen[t] = 'no existe en la PC';
    continue;
  }
  const deNube = columnas(nube, t);
  const nombresReal = new Set(columnas(real, t).map((c) => c.name));
  const faltan = deNube.filter((c) => !nombresReal.has(c.name));
  // Una columna que la nube exige y la PC no tiene seria un error de version.
  const obligatoriasFaltantes = faltan.filter((c) => c.notnull && c.dflt_value === null);
  if (obligatoriasFaltantes.length) throw new Error(`${t}: la PC no tiene ${obligatoriasFaltantes.map((c) => c.name).join(', ')}`);
  const sobran = [...nombresReal].filter((n) => !deNube.some((c) => c.name === n));
  if (sobran.length) throw new Error(`${t}: columnas de la PC que la nube no tiene: ${sobran.join(', ')}`);

  const cols = deNube.filter((c) => nombresReal.has(c.name));
  const esFecha = new Set(cols.filter((c) => /DATE/i.test(c.type)).map((c) => c.name));
  let filas = real.prepare(`SELECT ${cols.map((c) => `"${c.name}"`).join(', ')} FROM "${t}" ORDER BY rowid`).all();

  if (t === 'business_profile') {
    filas = filas.slice(0, 1);
    if (!esCambio) filas = filas.map((f) => ({
      ...f,
      relevo_pedidos_url: null,
      relevo_pedidos_clave: null,
      cloudflare_api_token: null,
      cloudflare_account_id: null,
      cloudflare_pages_project: null,
    }));
  }
  if (t === 'invoices') filas = filas.map((f) => ({ ...f, pdf_url: null }));

  for (const f of filas) {
    const valores = cols.map((c) => valorSql(f[c.name], esFecha.has(c.name)));
    lineas.push(`INSERT INTO "${t}" (${cols.map((c) => `"${c.name}"`).join(', ')}) VALUES (${valores.join(', ')});`);
  }
  resumen[t] = filas.length;
}

fs.writeFileSync(salida, lineas.join('\n') + '\n');
console.log(JSON.stringify(resumen, null, 1));
console.log(esCambio ? 'MODO CAMBIO: relevo y Cloudflare Pages copiados (la nube toma los pedidos).' : 'Modo prueba: relevo y Cloudflare Pages vacios en la nube.');
console.log(`SQL: ${salida} (${(fs.statSync(salida).size / 1024).toFixed(0)} KB)`);
