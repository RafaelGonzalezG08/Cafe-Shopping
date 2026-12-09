/**
 * Reglas de la sesion: se pide la contraseña cada vez que se abre la app y
 * tras 30 minutos sin tocarla, aunque siga abierta. El correo se recuerda
 * (localStorage, sobrevive a cerrar la app); el token y la hora de la ultima
 * actividad NO (sessionStorage: se borran al cerrar la ventana / la app del
 * celular, que es justo lo que se busca).
 */
export const MINUTOS_INACTIVIDAD = 30;
const LIMITE_MS = MINUTOS_INACTIVIDAD * 60_000;

const CLAVE_ULTIMO_CORREO = 'cafe-shopping-ultimo-correo';
const CLAVE_ACTIVIDAD = 'cafe-shopping-actividad';
const CLAVE_EXPIRADA = 'cafe-shopping-sesion-expirada';

/** true si pasaron al menos 30 minutos desde `ultima` (null = sin registro). */
export function inactividadSuperada(
  ultima: number | null,
  ahora: number = Date.now(),
  limiteMs: number = LIMITE_MS,
): boolean {
  return ultima !== null && ahora - ultima >= limiteMs;
}

export function leerActividad(): number | null {
  try {
    const raw = sessionStorage.getItem(CLAVE_ACTIVIDAD);
    const n = raw === null ? NaN : Number(raw);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

export function marcarActividad(ahora: number = Date.now()): void {
  try {
    sessionStorage.setItem(CLAVE_ACTIVIDAD, String(ahora));
  } catch {
    /* sin sessionStorage la sesion igual funciona, solo no sobrevive a recargar */
  }
}

export function olvidarActividad(): void {
  try {
    sessionStorage.removeItem(CLAVE_ACTIVIDAD);
  } catch {
    /* nada que limpiar */
  }
}

export function actividadVencida(ahora: number = Date.now()): boolean {
  return inactividadSuperada(leerActividad(), ahora);
}

export function guardarUltimoCorreo(correo: string): void {
  try {
    localStorage.setItem(CLAVE_ULTIMO_CORREO, correo.trim());
  } catch {
    /* sin persistencia: simplemente se vuelve a escribir */
  }
}

export function leerUltimoCorreo(): string {
  try {
    return localStorage.getItem(CLAVE_ULTIMO_CORREO) ?? '';
  } catch {
    return '';
  }
}

/**
 * Deja el motivo por el que se cerro la sesion para que el login lo explique
 * (ej. "Tu cuenta se abrio en otro dispositivo"). Por defecto, inactividad.
 */
export function guardarAvisoCierre(
  mensaje = `Cerramos tu sesion por ${MINUTOS_INACTIVIDAD} minutos sin actividad.`,
): void {
  try {
    sessionStorage.setItem(CLAVE_EXPIRADA, mensaje);
  } catch {
    /* solo se pierde el mensaje */
  }
}

/** Solo lee el aviso (sin borrarlo): es seguro llamarla durante el render. */
export function leerAvisoCierre(): string | null {
  try {
    return sessionStorage.getItem(CLAVE_EXPIRADA);
  } catch {
    return null;
  }
}

/** Borra el aviso para que salga una sola vez (llamar desde un efecto). */
export function borrarAvisoCierre(): void {
  try {
    sessionStorage.removeItem(CLAVE_EXPIRADA);
  } catch {
    /* nada que borrar */
  }
}
