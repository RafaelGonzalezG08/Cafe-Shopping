-- Filas que la app espera encontrar en una base nueva.
--
-- Las fechas van en MILISEGUNDOS (entero), igual que las guarda Prisma en la
-- app de escritorio: asi las filas copiadas de una base real y las creadas
-- aqui se comparan y ordenan igual.

-- Usuario de sistema al que se atribuyen las ventas del catalogo web. No
-- puede iniciar sesion (el hash no corresponde a ninguna clave conocida).
-- Mismo id y hash que la migracion 20260905120100_usuario_ventas_web.
INSERT INTO "users" ("id", "nombre", "email", "password_hash", "role", "activo", "created_at", "updated_at")
SELECT 'usuario-ventas-web', 'Ventas web', 'ventas-web@cafeshopping.local',
       '$2b$10$hBfYCS26L8RImtG22db4VePqV7nGaG/t1dThVW.ncdGk.BhAJGvYS', 'CAJERO', 1,
       CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE NOT EXISTS (SELECT 1 FROM "users" WHERE "email" = 'ventas-web@cafeshopping.local');

-- Perfil del negocio: fila unica que leen Configuracion y la factura.
INSERT INTO "business_profile" ("id", "updated_at")
SELECT 'perfil-negocio', CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE NOT EXISTS (SELECT 1 FROM "business_profile");
