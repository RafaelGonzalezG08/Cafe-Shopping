import { api } from '../lib/api';
import type { AuthUser, Role } from '../types';

type RespuestaAuth = { accessToken: string; user: AuthUser };

export interface SesionActiva {
  id: string;
  dispositivo: string;
  creadaEn: string;
  ultimaInteraccion: string;
  esActual: boolean;
  usuario: { nombre: string; email: string; role: Role };
}

export const authApi = {
  /**
   * `forzar`: cerrar la sesion que la cuenta tenga abierta en otro dispositivo
   * y entrar aqui. Sin el, si esta abierta en otro lado responde 409 con
   * detalle.codigo = 'SESION_ACTIVA'.
   */
  login: (email: string, password: string, forzar = false) =>
    api
      .post<RespuestaAuth>(
        '/auth/login',
        { email, password, ...(forzar ? { forzar } : {}) },
        { skipErrorToast: true },
      )
      .then((r) => r.data),

  /** true solo en una instalacion que todavia no tiene administrador. */
  necesitaConfiguracion: () =>
    api.get<{ necesitaConfiguracion: boolean }>('/auth/setup-status').then((r) => r.data.necesitaConfiguracion),

  /** Crea el administrador del primer arranque y devuelve la sesion ya iniciada. */
  configurar: (datos: { nombre: string; email: string; password: string; codigo?: string }) =>
    api.post<RespuestaAuth>('/auth/setup', datos, { skipErrorToast: true }).then((r) => r.data),

  /** Usuarios conectados ahora mismo (solo ADMIN). */
  sesiones: () => api.get<SesionActiva[]>('/auth/sesiones').then((r) => r.data),

  cerrarSesionDe: (sesionId: string) => api.delete(`/auth/sesiones/${sesionId}`).then((r) => r.data),
};
