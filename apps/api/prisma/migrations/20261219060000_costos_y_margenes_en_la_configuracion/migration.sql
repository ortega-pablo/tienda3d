-- Ver costos y márgenes en la configuración (plan de unificación, F25·8,
-- decisión D26 ampliada otra vez el 2026-12-19): el permiso de F25·2 cubre
-- también los markups y parámetros de costo de la configuración (el markup base
-- y las escalas de las categorías, las escalas de los llaveros, los parámetros
-- de costo, el costo de los equipos y el markup propio de un cliente especial)
-- y el costo de los insumos (precio vigente, historial, costo de los
-- movimientos de stock y valor en stock). Sin él no se ven ni se cargan. No
-- cambia quién lo tiene: solo su descripción, que es lo que se lee en Roles.

UPDATE "permissions"
SET "description" = 'Ver costos y márgenes: el costo, la ganancia y el markup de las cotizaciones, los productos, los clientes y la producción, el desglose de cada cotización, los markups y parámetros de costo de la configuración y el costo de los insumos'
WHERE "key" = 'pricing:margins:read';
