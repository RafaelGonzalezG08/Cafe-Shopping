-- Foto de portada de cada categoria, para el catalogo web ("Compra por
-- categoria", estilo Amazon). Solo existe en la nube: el backend de la PC
-- no la usa, y el script de copia (migrar-datos.mjs) inserta solo las
-- columnas que la PC tiene, asi que esta queda en NULL sin romper nada.
ALTER TABLE "categories" ADD COLUMN "portada_url" TEXT;
