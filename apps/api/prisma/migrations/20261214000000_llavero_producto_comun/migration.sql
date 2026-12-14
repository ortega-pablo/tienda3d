-- F24·3 (D24): un llavero de catálogo se cotiza como cualquier producto.
--
-- Los productos tipo llavero pasan a ser productos comunes con sus piezas
-- individuales: se borran las piezas de tanda (si alguna pintaba un color de la
-- tienda, esa relación cae en cascada) y se sacan el tipo de producto y el
-- alcance de pieza. La grilla de escalas de llavero (`keychain_scale_tiers`)
-- queda: la usa el cotizador de llaveros personalizados.

DELETE FROM "product_pieces" WHERE "scope" = 'BATCH';

ALTER TABLE "products" DROP COLUMN "kind";
ALTER TABLE "product_pieces" DROP COLUMN "scope";

DROP TYPE "ProductKind";
DROP TYPE "PieceScope";
