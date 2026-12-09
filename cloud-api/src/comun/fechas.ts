// Fechas en hora de Republica Dominicana. El Worker corre en UTC; RD es
// UTC-4 todo el año (no hay horario de verano), asi que basta un
// desplazamiento fijo. Mismo criterio que backend/src/common/date-range.ts:
// un "YYYY-MM-DD" del calendario es el dia COMPLETO en hora local, no
// medianoche UTC (que en RD es las 8:00 PM del dia anterior).

const DESFASE_RD_MS = 4 * 60 * 60 * 1000;
const SOLO_FECHA = /^\d{4}-\d{2}-\d{2}$/;

/** Inicio del dia (00:00 RD) en milisegundos. Una fecha con hora se respeta tal cual. */
export function desdeMs(valor: string): number {
  if (!SOLO_FECHA.test(valor)) return new Date(valor).getTime();
  const [a, m, d] = valor.split('-').map(Number);
  return Date.UTC(a, m - 1, d) + DESFASE_RD_MS;
}

/** Fin del dia (23:59:59.999 RD) en milisegundos, inclusivo. */
export function hastaMs(valor: string): number {
  if (!SOLO_FECHA.test(valor)) return new Date(valor).getTime();
  const [a, m, d] = valor.split('-').map(Number);
  return Date.UTC(a, m - 1, d + 1) + DESFASE_RD_MS - 1;
}

/** Año en curso en RD (el 31 de diciembre a las 9 PM en RD ya es 1 de enero en UTC). */
export function anioRd(ms = Date.now()): number {
  return new Date(ms - DESFASE_RD_MS).getUTCFullYear();
}

/** "YYYY-MM-DD" en hora de RD. */
export function diaRd(ms: number): string {
  return new Date(ms - DESFASE_RD_MS).toISOString().slice(0, 10);
}
