import { api } from './api';
import { useAuthStore } from '../store/auth.store';

/**
 * Cierra la sesion en el servidor y en este dispositivo. Avisar al servidor
 * importa: si no, la cuenta quedaria "abierta" aqui y bloquearia entrar
 * desde otro dispositivo hasta que la sesion venza sola.
 */
export async function cerrarSesion(): Promise<void> {
  try {
    await api.post('/auth/logout', undefined, { skipErrorToast: true, timeout: 4000 });
  } catch {
    // Sin conexion o la sesion ya estaba cerrada: igual se sale aqui, y el
    // servidor la da por cerrada solo al dejar de recibir latidos.
  }
  useAuthStore.getState().logout();
}
