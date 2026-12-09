-- En D1 no hay transacciones interactivas: una venta es un solo lote
-- (db.batch) que se aplica entero o no se aplica. Este trigger es lo que
-- hace fallar el lote si alguna linea dejaria el stock en negativo (dos
-- cajas vendiendo la ultima pieza a la vez): el lote se revierte completo,
-- incluido el numero de factura. Hace el papel del
-- `updateMany where stock >= cantidad` del backend de escritorio.
--
-- Es un trigger y no un CHECK porque SQLite no deja agregar un CHECK a una
-- tabla existente sin recrearla.
CREATE TRIGGER "products_stock_no_negativo"
BEFORE UPDATE OF "stock" ON "products"
WHEN NEW."stock" < 0
BEGIN
  SELECT RAISE(ABORT, 'STOCK_INSUFICIENTE');
END;
