// Copia de backend/src/auth/sesiones.util.ts: mismas reglas en la nube.

/**
 * Reglas de vida de una sesion (ver modelo Sesion en schema.prisma).
 *
 * Una sesion se da por cerrada sola en dos casos:
 *  - INACTIVIDAD: 30 min sin que el usuario toque la app, aunque siga abierta.
 *  - SIN_SEÑAL: 5 min sin latido del dispositivo, es decir, la app se cerro
 *    o el celular se apago/quedo sin internet. No se baja de 5 min porque un
 *    celular que pasa a WhatsApp a mandar una factura deja la app en segundo
 *    plano y Android frena sus temporizadores: con 2-3 min cerraba la sesion
 *    mientras el cajero seguia trabajando.
 */
export const MINUTOS_INACTIVIDAD = 30;
export const MINUTOS_SIN_SENAL = 5;
/** Cada cuanto manda el frontend su latido (bien por debajo de MINUTOS_SIN_SENAL). */
export const SEGUNDOS_LATIDO = 60;

export const MotivoCierre = {
  CERRADA_POR_USUARIO: 'CERRADA_POR_USUARIO',
  INACTIVIDAD: 'INACTIVIDAD',
  SIN_SENAL: 'SIN_SEÑAL',
  OTRO_DISPOSITIVO: 'OTRO_DISPOSITIVO',
  ADMIN: 'ADMIN',
} as const;
export type MotivoCierre = (typeof MotivoCierre)[keyof typeof MotivoCierre];

interface SesionViva {
  ultimoLatido: Date;
  ultimaInteraccion: Date;
  cerradaEn: Date | null;
}

/** null si la sesion sigue viva; si no, el motivo por el que vencio. */
export function motivoVencimiento(sesion: SesionViva, ahora: Date = new Date()): MotivoCierre | null {
  if (sesion.cerradaEn) return null;
  const t = ahora.getTime();
  if (t - sesion.ultimaInteraccion.getTime() >= MINUTOS_INACTIVIDAD * 60_000) return MotivoCierre.INACTIVIDAD;
  if (t - sesion.ultimoLatido.getTime() >= MINUTOS_SIN_SENAL * 60_000) return MotivoCierre.SIN_SENAL;
  return null;
}

/** Nombre corto y legible del dispositivo, a partir del User-Agent. */
export function describirDispositivo(userAgent: string | undefined): string {
  const ua = userAgent ?? '';
  if (/Electron\//.test(ua)) return 'Computadora (app de escritorio)';
  if (/iPhone|iPad|iPod/.test(ua)) return 'iPhone / iPad';
  if (/Android/.test(ua)) return /; wv\)/.test(ua) ? 'Celular (app)' : 'Celular Android (navegador)';
  if (/Windows/.test(ua)) return 'Computadora Windows (navegador)';
  if (/Macintosh/.test(ua)) return 'Mac (navegador)';
  return 'Dispositivo desconocido';
}

/** Mensaje para quien se quedo sin sesion, segun el motivo. */
export function mensajeCierre(motivo: string | null | undefined): string {
  switch (motivo) {
    case MotivoCierre.OTRO_DISPOSITIVO:
      return 'Tu cuenta se abrio en otro dispositivo, asi que esta sesion se cerro.';
    case MotivoCierre.INACTIVIDAD:
      return `Cerramos tu sesion por ${MINUTOS_INACTIVIDAD} minutos sin actividad.`;
    case MotivoCierre.SIN_SENAL:
      return 'Tu sesion se cerro porque la aplicacion estuvo cerrada o sin conexion.';
    case MotivoCierre.ADMIN:
      return 'Un administrador cerro tu sesion.';
    default:
      return 'Tu sesion ya no es valida. Vuelve a iniciar sesion.';
  }
}
