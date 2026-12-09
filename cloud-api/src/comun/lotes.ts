/**
 * D1 acepta como maximo 100 parametros por consulta: una lista de ids para
 * un `IN (...)` se parte en tandas. 90 deja margen para los parametros fijos
 * que lleve la misma consulta.
 */
export const TANDA_IN = 90;

export function enTandas<T>(lista: T[], tam = TANDA_IN): T[][] {
  const tandas: T[][] = [];
  for (let i = 0; i < lista.length; i += tam) tandas.push(lista.slice(i, i + tam));
  return tandas;
}

/** "?2, ?3, ?4" para `n` parametros empezando en `desde`. */
export const marcadores = (n: number, desde = 1) =>
  Array.from({ length: n }, (_, i) => `?${desde + i}`).join(', ');
