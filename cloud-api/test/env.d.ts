import type { D1Migration } from 'cloudflare:test';
import type { Env as EnvApp } from '../src/tipos';

// Tipo de `env` dentro de los tests: los bindings de la app + las migraciones
// que vitest.config.ts pasa para aplicarlas a la D1 local.
declare global {
  namespace Cloudflare {
    interface Env extends EnvApp {
      MIGRACIONES: D1Migration[];
    }
  }
}

export {};
