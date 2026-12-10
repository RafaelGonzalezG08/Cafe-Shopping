/** Lectura y escritura de estado_sistema (migracion 0004). */
export async function leerEstado(db: D1Database, clave: string): Promise<string | null> {
  const r = await db.prepare(`SELECT valor FROM estado_sistema WHERE clave = ?1`).bind(clave).first<{ valor: string }>();
  return r?.valor ?? null;
}

export async function guardarEstado(db: D1Database, clave: string, valor: string) {
  await db
    .prepare(`INSERT INTO estado_sistema (clave, valor) VALUES (?1, ?2) ON CONFLICT (clave) DO UPDATE SET valor = excluded.valor`)
    .bind(clave, valor)
    .run();
}
