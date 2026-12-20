import type { Rol } from './enums';

export interface Env {
  DB: D1Database;
  /** Fotos, logo y facturas (lo que era la carpeta uploads/). */
  ARCHIVOS: R2Bucket;
  JWT_SECRET: string;
  /** Codigo para crear el primer administrador de una base vacia. */
  CODIGO_CONFIGURACION?: string;
  /**
   * Enlace directo (Service Binding) al Worker del relevo de pedidos. Hace
   * falta porque Cloudflare no deja que un Worker llame por fetch() a la
   * direccion workers.dev de otro Worker de la MISMA cuenta: responde 404 sin
   * que la peticion llegue (asi se quedo trabado un pedido el 19-dic).
   */
  RELEVO?: Fetcher;
  /** Servicio de imagenes de Cloudflare: quitar el fondo en "Mejorar foto". */
  IMAGES?: ImagesBinding;
}

/** Usuario autenticado de la peticion (lo pone requiereSesion). */
export interface UsuarioActual {
  userId: string;
  email: string;
  role: Rol;
  nombre: string;
  sesionId: string;
}

export type AppEnv = { Bindings: Env; Variables: { usuario: UsuarioActual } };
