# CLAUDE.md — guía para trabajar en este repositorio

## Qué es

**Cafe Shopping** es un punto de venta (POS), facturación y reportes para un
negocio de **joyería** en República Dominicana. El nombre "Cafe Shopping" es
histórico: hoy el catálogo son piezas de joyería (material PLATA/ORO/…), los
montos son en **RD$** y la factura se manda por **WhatsApp**.

Corre como una **app de escritorio de Windows** (Electron), sin Docker, sin
PostgreSQL, sin servidor. Un solo usuario/PC por instalación.

## Arquitectura (importante entenderla antes de tocar nada)

```
Electron (desktop/main.js)
 ├─ backend  → proceso hijo Node (backend/dist/main.js), NestJS + Prisma + SQLite
 │             corre con el Node que ya trae Electron (ELECTRON_RUN_AS_NODE)
 ├─ frontend → build de Vite servido por un mini HTTP server (desktop/nativo.js)
 ├─ facturas → el backend arma el HTML; lo DIBUJA el dispositivo (PC o celular)
 │             y sube el PNG (ver frontend/src/lib/facturaImagen.ts)
 └─ WhatsApp → agente AutoHotkey (send_whatsapp_agent.ahk / .exe) que vigila una
               cola de archivos en uploads/whatsapp-queue/ y pega el PNG + texto
               en WhatsApp Desktop
```

- **Base de datos**: SQLite, un archivo en `%APPDATA%\<nombre>\datos\cafe-shopping.db`.
  En desarrollo: `backend/prisma/dev.db`.
- **Migraciones**: se aplican en el arranque **sin el CLI de Prisma**, leyendo
  los `.sql` de `backend/prisma/migrations/` (ver `backend/src/prisma/migrations.service.ts`).
  Usa la misma tabla `_prisma_migrations` que Prisma, así que `prisma migrate dev`
  en desarrollo y este servicio en producción comparten estado.
- **Catálogo web**: página estática que el backend genera a una carpeta de
  `Documentos` (`backend/src/catalogo/`). El negocio la sube a cualquier hosting.
- **Relevo de pedidos** (`cloud-relay/`): Cloudflare Worker opcional que recibe
  los pedidos del catálogo y los guarda un rato para que la app los recoja sola.
  Se publica con `npx wrangler deploy` desde `cloud-relay/`. KV gratis = 1.000
  `list()` al día: cada lista va detrás de una marca (`estado:pedidos/ventas`)
  y solo se lista si llegó algo. Desde el cambio a la nube SOLO la nube revisa
  el relevo; la base de la PC lo tiene vacío (si no, se pasa del tope y además
  le quitaría pedidos a la nube).
- **API en la nube** (`cloud-api/`, EN CONSTRUCCIÓN): reemplazo del backend
  NestJS en Cloudflare Workers (plan gratis) + D1 + R2, para usar la app sin la
  PC. Hono + SQL directo a D1 (sin Prisma: con D1 ignora las transacciones).
  Mismas rutas `/api/...` y misma forma de respuesta que el backend; mismas
  tablas (`migrations/0001` sale de `prisma migrate diff`). Fechas en
  **milisegundos** y booleanos 0/1 como los guarda Prisma, para copiar los datos
  reales tal cual (`db.ts → fila()` los convierte a ISO / boolean). Límite del
  plan gratis: **10 ms de CPU por petición** (esperar a D1 no cuenta); bcrypt
  (~120 ms) se tolera porque los logins son pocos. Tests: `cd cloud-api && npm test`
  (corren en Miniflare con D1 local).
  Sin transacciones interactivas: cada escritura va en UN `db.batch()` (todo o
  nada). El stock lo protege el trigger `products_stock_no_negativo`
  (migracion 0003) y el numero de factura se calcula dentro del INSERT. Listas
  de ids en tandas de 90 (D1 admite 100 parametros). Archivos en R2 con la
  misma clave que `uploads/`. Envio por WhatsApp desde la nube: siempre
  "directo" (lo manda el dispositivo), el agente AHK de la PC no se alcanza.
  Cron Triggers (wrangler.jsonc): 1:00 AM RD deudas vencidas; cada 3 min relevo
  de pedidos/ventas web y republicar el catalogo si cambio. El catalogo en
  Pages es solo el index.html: las fotos salen de `GET /catalogo/fotos/*`
  (publica, solo products/ y branding/). Sin portar a proposito: data-import
  (ya no hay PCs que sincronizar) y backups (D1 Time Travel).
  "Mejorar foto" de productos: la nube quita el fondo con el binding IMAGES
  (Cloudflare Images, `segment: foreground`; 5.000 gratis al mes y luego falla
  con 9422 sin cobrar) y el dispositivo arma el fondo de estudio y la luz
  (frontend/src/lib/mejorarFoto.ts). En `wrangler dev` local el binding es un
  simulador que NO quita el fondo.
  Publicada en https://cafe-shopping-api.joserafaelg0812.workers.dev (secretos en
  cloud-api/.secretos-produccion.json, ignorado por git). Copiar los datos de
  la PC (re-ejecutable, BORRA lo de la nube primero; siempre sobre una COPIA
  de la .db): cloud-api/scripts/migrar-datos.mjs y subir-archivos.mjs. La
  copia deja vacios el relevo y Cloudflare Pages del perfil: se ponen el dia
  del cambio, o la nube le quitaria los pedidos a la PC.

## Comandos

Node no siempre está en el PATH; si `npm` no responde, está en
`C:\Program Files\nodejs\`. Los scripts `.claude/run-*.cmd` levantan los dev
servers manejando eso.

```bash
# Desarrollo (dos terminales)
cd backend  && npm install && npx prisma generate && npm run start:dev   # :3000
cd frontend && npm install && npm run dev                                # :5173

# Probar la app real (Electron + render de facturas + agente)
cd desktop && npm install && npm start
# ojo: usa la base de %APPDATA%\cafe-shopping-desktop\datos\ (datos reales si
# ya la usaste). Para una base aparte: set CAFE_SHOPPING_TEST_DATA_DIR=...

# Compilar el instalador
cd desktop && node compilar.js 2.0.24   # sube versión + compila todo + electron-builder

# Chequeos (lo mismo que corre .github/workflows/ci.yml en cada push/PR)
cd backend  && npm run build && npm test && npm run test:e2e
cd frontend && npm run build   # incluye tsc
```

Los tests e2e crean su propia base SQLite temporal (`test/global-setup.ts`),
no tocan `dev.db`. El instalador se publica al empujar un tag `vX.Y.Z`
(`build.yml`).

## Convenciones del código

- **Español** en todo: nombres de funciones/variables nuevas, comentarios,
  mensajes de error al usuario, mensajes de commit. Los comentarios explican el
  **porqué** (a menudo "esto pasó en producción con los datos reales"), no el qué.
- **Enums**: SQLite no tiene enums. Se definen como objetos `as const` en
  `backend/src/common/enums.ts` y en el schema son `String`. Al filtrar por
  varios valores, **enumerar en positivo** (`{ in: [...] }`), nunca `{ not: X }`:
  con ~2400 clientes, la negación revienta el límite de parámetros de SQLite.
- **Llaves foráneas**: SQLite no deja `ALTER TABLE ADD CONSTRAINT`, así que las
  FKs nuevas van con el patrón "recrear tabla" que genera Prisma. `client_debts`,
  `web_orders` y `products.categoria` YA tienen FK real (CASCADE / SET NULL);
  `MigrationsService` aplica esas migraciones dentro de una transacción con
  `PRAGMA defer_foreign_keys = ON`.
- **Envío por WhatsApp**: no bloquea la petición. `POST /sales/:id/send-invoice-whatsapp`
  encola (marca `invoice.whatsappEstado = EN_COLA`) y `WhatsappQueueService`
  procesa en segundo plano con reintentos.
- **Errores**: lanzar `BadRequestException`/`NotFoundException` con mensaje claro
  en español. `common/filters/http-exception.filter.ts` traduce los errores de
  Prisma (P2002/P2003/P2025) a mensajes legibles; todo lo demás es 500.
- **Facturas**: el backend NO dibuja (para poder vivir en la nube sin navegador).
  `GET /invoices/venta/:saleId/html` da el HTML + una `huella`; el dispositivo lo
  dibuja (`dibujarFacturaPng`, html-to-image a 3x) y lo sube con
  `POST /invoices/venta/:saleId/imagen`. Si la venta cambió entre medio (abono,
  corrección) la huella no coincide → 409 y se vuelve a dibujar. Al corregir o
  abonar, `marcarDesactualizada()` borra `pngUrl` y la imagen se regenera donde se
  necesite (`<FacturaImagen saleId>` y `asegurarImagenFactura()` antes de enviar).
  El archivo sigue siendo `invoices/<numero>.png`: el agente de WhatsApp lo busca
  por ese nombre, y en WebP WhatsApp lo trataría como sticker.

## Trampas conocidas

- **No hay usuario por defecto.** El administrador lo crea el dueño en la
  pantalla de primer arranque (`Login.tsx` → `POST /auth/setup`, solo desde
  loopback y solo si no hay usuarios reales). "Usuarios reales" excluye a
  `ventas-web@cafeshopping.local`, que la migración inserta en TODA base: si lo
  contaras, una instalación nueva nunca pediría crear el administrador. Al
  actualizar la app la base se conserva, así que no vuelve a pedirse. Los
  usuarios demo de `prisma/seed.ts` son solo para desarrollo.

- **Una sesión por cuenta.** Cada token lleva `sid` (tabla `sesiones`) y
  `JwtStrategy` lo valida en cada petición. Login con la cuenta abierta en otro
  dispositivo → 409 `detalle.codigo = SESION_ACTIVA`; con `forzar: true` cierra
  la otra. La sesión vence sola por 30 min sin interacción o 5 min sin latido
  (`POST /auth/latido` cada 60 s, ver `useCierrePorInactividad`); reglas en
  `auth/sesiones.util.ts`. Cualquier cierre de sesión debe pasar por
  `cerrarSesion()` del frontend (avisa al servidor), no por `logout()` del
  store a secas, o la cuenta queda bloqueada hasta que venza.

- El **carrito del POS se guarda en localStorage** (`usePersistedState`, clave
  con prefijo `cafe-shopping:borrador:`, TTL 12h). Si se borran productos
  después (limpiar duplicados, importar inventario), el carrito guarda IDs
  muertos → `sale.create` fallaba con FK. Hoy: `sales.service.ts → validarReferencias()`
  avisa qué quitar y `POS.tsx` limpia las líneas muertas al cargar.
- `compilar.js` **sube la versión** de `desktop/package.json` en cada corrida si
  no le pasás el número. Pasá siempre el número que querés.
- El backend hijo corre con `--max-old-space-size=512`.
- `PRISMA_MIGRATIONS_DIR`, `DATABASE_URL`, `UPLOADS_DIR`, `JWT_SECRET`, etc. los
  inyecta `desktop/nativo.js` al hijo; en desarrollo salen de `backend/.env`.

## Historia

La app nació como web con Docker + PostgreSQL + nginx + Puppeteer + Twilio (rama
`main`). La rama `version-nativa` la migró a Electron + SQLite. Muchos
comentarios dicen "en la versión con Docker esto era X" — es contexto, no código
vivo. Los archivos de Docker se eliminaron en `version-nativa`.
