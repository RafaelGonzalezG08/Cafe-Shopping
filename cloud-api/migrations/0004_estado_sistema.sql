-- Valores sueltos que el sistema necesita recordar entre ejecuciones (un
-- Worker no guarda nada en memoria de una peticion a otra). Hoy: la huella
-- del ultimo catalogo publicado y la direccion publica de la API.
CREATE TABLE "estado_sistema" (
    "clave" TEXT NOT NULL PRIMARY KEY,
    "valor" TEXT NOT NULL
);
