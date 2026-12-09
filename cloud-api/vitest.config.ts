import { defineConfig } from 'vitest/config';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';

// Los tests corren dentro del runtime real de Workers (Miniflare) con una D1
// local a la que se le aplican las mismas migraciones que a la base real.
export default defineConfig(async () => {
  const migraciones = await readD1Migrations('./migrations');
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './wrangler.jsonc' },
        miniflare: {
          bindings: {
            JWT_SECRET: 'secreto-de-prueba',
            CODIGO_CONFIGURACION: 'codigo-de-prueba',
            MIGRACIONES: migraciones,
          },
        },
      }),
    ],
    test: { setupFiles: ['./test/preparar.ts'] },
  };
});
