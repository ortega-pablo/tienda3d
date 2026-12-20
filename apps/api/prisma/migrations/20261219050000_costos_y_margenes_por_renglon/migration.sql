-- Ver costos y márgenes por renglón (plan de unificación, F25·7, decisión D26
-- ampliada el 2026-12-19): el permiso de F25·2 cubre también el costo, la
-- ganancia y el markup de cada renglón de una cotización y de su vista previa,
-- el costeo y los precios de un producto, los precios de un producto para un
-- cliente, el costo de las órdenes de producción y el del tablero. No cambia
-- quién lo tiene: solo su descripción, que es lo que se lee en Roles.

UPDATE "permissions"
SET "description" = 'Ver costos y márgenes: el costo, la ganancia y el markup de las cotizaciones, los productos, los clientes y la producción, y el desglose de cada cotización'
WHERE "key" = 'pricing:margins:read';
