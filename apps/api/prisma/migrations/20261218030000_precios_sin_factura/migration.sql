-- Ver precios sin factura (plan de unificación, F25·3, decisión D27): cotizar con
-- el canal sin factura (Efectivo) y ver sus precios, en las cotizaciones, los
-- precios del producto y el catálogo de un cliente, quedan para quien tiene este
-- permiso. Hasta acá existía pero no controlaba nada.
--
-- Lo creaba el seed, con la clave como descripción: acá toma su nombre. De
-- entrada lo tiene solo el admin; se le puede dar a otro rol desde Roles. El de
-- solo lectura lo recibía por terminar en `:read` y lo pierde, una sola vez; el
-- seed ya no se lo da (`ADMIN_ONLY_PERMISSIONS`). El operador no lo recibía del
-- seed y se le saca igual, por si alguien se lo dio cuando no hacía nada. Un rol
-- creado desde Administración > Roles conserva lo que le dio el admin.

INSERT INTO "permissions" ("id", "key", "description")
VALUES (
  'pricing_perm_no_invoice_read',
  'pricing:no-invoice:read',
  'Ver precios sin factura: cotizar con el canal Efectivo y ver sus precios en las cotizaciones, los productos y el catálogo de un cliente'
)
ON CONFLICT ("key") DO UPDATE SET "description" = EXCLUDED."description";

INSERT INTO "role_permissions" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "roles" r
CROSS JOIN "permissions" p
WHERE r."name" = 'admin' AND p."key" = 'pricing:no-invoice:read'
ON CONFLICT ("roleId", "permissionId") DO NOTHING;

DELETE FROM "role_permissions" rp
USING "roles" r, "permissions" p
WHERE rp."roleId" = r."id"
  AND rp."permissionId" = p."id"
  AND r."name" IN ('operator', 'viewer')
  AND p."key" = 'pricing:no-invoice:read';
