import { useEffect } from 'react';
import { api } from './api';
import { actividadVencida, guardarAvisoCierre, leerActividad, marcarActividad } from './sesion';
import { cerrarSesion } from './cerrarSesion';

const REVISAR_CADA_MS = 15_000;
const NO_REGISTRAR_MAS_SEGUIDO_QUE_MS = 5_000;
/** Mismo valor que SEGUNDOS_LATIDO en backend/src/auth/sesiones.util.ts. */
const LATIDO_CADA_MS = 60_000;

// Solo gestos deliberados: el movimiento del mouse y las consultas que la app
// hace sola cada minuto NO cuentan como actividad.
const EVENTOS = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll'] as const;

/**
 * Cierra la sesion tras 30 minutos sin que el usuario toque nada, aunque la
 * app siga abierta. El borrador del POS y de los formularios ya se guarda
 * solo (usePersistedState), asi que no se pierde lo que se estaba haciendo.
 *
 * Ademas manda al servidor un latido cada minuto con la hora de la ultima
 * interaccion: el servidor es el que manda (cierra la sesion por
 * inactividad o si dejan de llegar latidos, o sea, si se cerro la app), y si
 * la sesion ya no vale responde 401 y el interceptor de api.ts saca al login.
 */
export function useCierrePorInactividad() {
  useEffect(() => {
    let ultimoRegistro = 0;

    function cerrarSiVencio(): boolean {
      if (!actividadVencida()) return false;
      guardarAvisoCierre();
      void cerrarSesion();
      return true;
    }

    function alActividad() {
      // Si ya vencio, un clic tardio no debe "revivir" la sesion antes de que
      // la revision periodica llegue a cerrarla.
      if (cerrarSiVencio()) return;
      const ahora = Date.now();
      if (ahora - ultimoRegistro < NO_REGISTRAR_MAS_SEGUIDO_QUE_MS) return;
      ultimoRegistro = ahora;
      marcarActividad(ahora);
    }

    function latido() {
      if (cerrarSiVencio()) return;
      const ultima = leerActividad();
      void api
        .post(
          '/auth/latido',
          { interaccion: ultima ? new Date(ultima).toISOString() : undefined },
          { skipErrorToast: true },
        )
        .catch(() => {
          /* sin conexion: la franja "Sin conexion con la PC" ya lo avisa */
        });
    }

    // scroll no burbujea: se escucha en captura (el area que scrollea es <main>).
    for (const e of EVENTOS) window.addEventListener(e, alActividad, { passive: true, capture: true });
    // Al volver a la app (desde WhatsApp, por ejemplo) se late enseguida: si la
    // sesion se cerro mientras tanto, se sale al login de una vez.
    const alVolver = () => {
      if (document.visibilityState === 'visible') latido();
    };
    document.addEventListener('visibilitychange', alVolver);
    window.addEventListener('focus', alVolver);
    const revision = setInterval(() => void cerrarSiVencio(), REVISAR_CADA_MS);
    const pulso = setInterval(latido, LATIDO_CADA_MS);
    latido();

    return () => {
      for (const e of EVENTOS) window.removeEventListener(e, alActividad, { capture: true });
      document.removeEventListener('visibilitychange', alVolver);
      window.removeEventListener('focus', alVolver);
      clearInterval(revision);
      clearInterval(pulso);
    };
  }, []);
}
