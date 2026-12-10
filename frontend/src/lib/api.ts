import axios from 'axios';
import toast from 'react-hot-toast';
import { useAuthStore } from '../store/auth.store';
import { guardarAvisoCierre } from './sesion';
import { baseServidor } from './servidor';

declare module 'axios' {
  export interface AxiosRequestConfig {
    /**
     * Marca una peticion cuyo error muestra el propio componente (con un
     * mensaje mas especifico). Sin esto, el interceptor de abajo tambien
     * mostraba su toast y el usuario veia el MISMO error dos veces.
     */
    skipErrorToast?: boolean;
  }
}

/**
 * La direccion se decide en cada peticion (ver lib/servidor.ts): el selector
 * del Login puede cambiar entre esta PC y la nube sin recargar la app.
 */
export const api = axios.create();

api.interceptors.request.use((config) => {
  config.baseURL = `${baseServidor()}/api`;
  const token = useAuthStore.getState().token;
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

api.interceptors.response.use(
  (response) => response,
  (error) => {
    const status = error?.response?.status;
    const message = error?.response?.data?.message || 'Ocurrio un error inesperado.';

    if (status === 401) {
      // La sesion la cerro el servidor (la cuenta entro en otro dispositivo,
      // un admin la cerro, inactividad, app cerrada): el login dice por que.
      if (error?.response?.data?.detalle?.codigo === 'SESION_CERRADA') {
        guardarAvisoCierre(String(message));
      }
      useAuthStore.getState().logout();
    }
    // Sin "response" es que la peticion ni siquiera llego a la PC (WiFi
    // cortada, la PC apagada/durmiendo) -- eso ya lo avisa la franja de
    // "Sin conexion con la PC" (ver useConexionPc en Layout.tsx), un toast
    // encima por cada peticion que fallo seria ruido repetido de lo mismo.
    if (status !== 401 && error?.response && !error?.config?.skipErrorToast) {
      const texto = Array.isArray(message) ? message.join(', ') : String(message);
      // `id` estable por mensaje: si varias peticiones fallan con lo mismo
      // (o el usuario reintenta el mismo boton), react-hot-toast reemplaza el
      // toast en vez de apilar cinco copias identicas en pantalla.
      toast.error(texto, { id: `err:${status}:${texto}` });
    }
    return Promise.reject(error);
  },
);

export function apiUrl(path: string) {
  return `${baseServidor()}${path}`;
}

/**
 * Le pega el token de sesion como query string a una URL de /uploads.
 *
 * Esas imagenes las carga un <img src=...> o un <a href=...> del navegador,
 * que no puede mandar el header Authorization -- por eso el backend acepta el
 * mismo JWT tambien por ?token= (ver uploads-auth.middleware.ts). Sin esto,
 * abrir la app desde el celular (backend escuchando en la red, no solo en
 * localhost) dejaria las fotos de productos y facturas visibles a cualquiera
 * en la misma WiFi con solo adivinar el nombre del archivo.
 */
export function urlConToken(url: string): string {
  const token = useAuthStore.getState().token;
  if (!token) return url;
  const separador = url.includes('?') ? '&' : '?';
  return `${url}${separador}token=${encodeURIComponent(token)}`;
}
