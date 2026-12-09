import type { Rol } from './enums';

export interface Env {
  DB: D1Database;
  /** Fotos, logo y facturas (lo que era la carpeta uploads/). */
  ARCHIVOS: R2Bucket;
  JWT_SECRET: string;
  /** Codigo para crear el primer administrador de una base vacia. */
  CODIGO_CONFIGURACION?: string;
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
