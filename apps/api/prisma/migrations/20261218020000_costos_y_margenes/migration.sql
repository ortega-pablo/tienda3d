-- Ver costos y márgenes (plan de unificación, F25·2, decisión D26): el desglose
-- del cálculo de cada cotización y el markup y la ganancia del catálogo de un
-- cliente quedan para quien tiene este permiso. Hasta acá el desglose lo veía
-- quien tenía `parameter:read`, que el operador conserva para cotizar llaveros.
--
-- De entrada lo tiene solo el admin. El seed lo deja fuera de la lista base
-- (`ADMIN_ONLY_PERMISSIONS`): por terminar en `:read`, el de solo lectura lo
-- recibiría.

INSERT INTO "permissions" ("id", "key", "description")
VALUES (
  'pricing_perm_margins_read',
  'pricing:margins:read',
  'Ver costos y márgenes: el desglose de cada cotización y el markup y la ganancia del catálogo de un cliente'
)
ON CONFLICT ("key") DO NOTHING;

INSERT INTO "role_permissions" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "roles" r
CROSS JOIN "permissions" p
WHERE r."name" = 'admin' AND p."key" = 'pricing:margins:read'
ON CONFLICT ("roleId", "permissionId") DO NOTHING;
