/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_URL?: string;
  /** Direccion de la API en la nube (por defecto la de Cloudflare Workers del negocio). */
  readonly VITE_NUBE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
