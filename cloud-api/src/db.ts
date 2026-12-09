// Acceso a D1 con SQL directo (sin ORM). Prisma no sirve aqui: con D1 esta
// en vista previa e IGNORA las transacciones, y las ventas dependen de que
// numero de factura, stock y deuda se apliquen juntos (ver ventas: batch()).

/** Fechas como las guarda Prisma en SQLite: milisegundos desde 1970 (entero). */
export const ahora = () => Date.now();

/** ISO para el frontend (lo que devolvia Prisma). null se mantiene. */
export function iso(ms: number | string | null | undefined): string | null {
  if (ms === null || ms === undefined) return null;
  const n = typeof ms === 'number' ? ms : Number(ms);
  return new Date(Number.isFinite(n) ? n : ms).toISOString();
}

/**
 * Id nuevo con la misma pinta que los cuid de Prisma (empieza con "c", 25
 * caracteres): los ids viejos y nuevos conviven en las mismas tablas.
 */
export function nuevoId(): string {
  const tiempo = Date.now().toString(36).padStart(9, '0');
  const azar = [...crypto.getRandomValues(new Uint8Array(12))].map((b) => (b % 36).toString(36)).join('');
  return `c${tiempo}${azar}`.slice(0, 25);
}

const aCamel = (s: string) => s.replace(/_([a-z])/g, (_, l: string) => l.toUpperCase());

/**
 * Fila de D1 -> objeto como el que devolvia Prisma: claves en camelCase,
 * fechas en ISO y booleanos de verdad (SQLite los guarda como 0/1).
 */
export function fila<T = Record<string, unknown>>(
  row: Record<string, unknown> | null | undefined,
  { fechas = [], booleanos = [] }: { fechas?: string[]; booleanos?: string[] } = {},
): T | null {
  if (!row) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    const clave = aCamel(k);
    if (fechas.includes(clave)) out[clave] = iso(v as number | null);
    else if (booleanos.includes(clave)) out[clave] = v === null ? null : Boolean(v);
    else out[clave] = v;
  }
  return out as T;
}

export const filas = <T>(rows: Record<string, unknown>[], opciones?: Parameters<typeof fila>[1]) =>
  rows.map((r) => fila<T>(r, opciones) as T);

/** Registra un cambio en audit_logs. Nunca lanza: auditar no debe tumbar la operacion. */
export async function auditar(
  db: D1Database,
  entity: string,
  entityId: string,
  action: 'CREATE' | 'UPDATE' | 'DELETE',
  userId: string | undefined,
  changes?: unknown,
): Promise<void> {
  try {
    await db
      .prepare(
        `INSERT INTO audit_logs (id, entity, entity_id, action, user_id, changes, timestamp)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
      )
      .bind(nuevoId(), entity, entityId, action, userId ?? null, changes === undefined ? null : JSON.stringify(changes), ahora())
      .run();
  } catch (error) {
    console.warn(`No se pudo registrar auditoria para ${entity}:${entityId} - ${error}`);
  }
}
