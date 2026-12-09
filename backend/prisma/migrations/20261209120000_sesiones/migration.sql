-- Sesiones por dispositivo: una cuenta solo puede tener una sesion activa a la vez.
-- CreateTable
CREATE TABLE "sesiones" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "user_id" TEXT NOT NULL,
    "dispositivo" TEXT NOT NULL,
    "ip" TEXT,
    "creada_en" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ultimo_latido" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ultima_interaccion" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cerrada_en" DATETIME,
    "motivo_cierre" TEXT,
    CONSTRAINT "sesiones_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "sesiones_user_id_cerrada_en_idx" ON "sesiones"("user_id", "cerrada_en");

