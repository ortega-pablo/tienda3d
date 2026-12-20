-- Correr el cierre mensual (plan de unificación, F26·6, decisión D33): correr a
-- mano, desde Clientes, el cierre de los compromisos mensuales de los clientes
-- (`POST customers/cron/monthly-close`) queda para quien tiene este permiso,
-- porque puede suspender el mayoreo de un cliente. Hasta acá lo pedía
-- `customer:write`, que tiene también el operador. El cierre automático del día
-- 1 sigue igual.
--
-- De entrada lo tiene solo el admin; se le puede dar a otro rol desde Roles. El
-- seed lo deja fuera de la lista base (`ADMIN_ONLY_PERMISSIONS`): el operador
-- recibe todo lo de esa lista que no tenga excluido.

INSERT INTO "permissions" ("id", "key", "description")
VALUES (
  'cust_perm_monthly_close',
  'customer:monthly-close',
  'Correr el cierre mensual: cerrar a mano, desde Clientes, el mes de los compromisos de los clientes, que suspende el mayoreo de quien no llegó'
)
ON CONFLICT ("key") DO UPDATE SET "description" = EXCLUDED."description";

INSERT INTO "role_permissions" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "roles" r
CROSS JOIN "permissions" p
WHERE r."name" = 'admin' AND p."key" = 'customer:monthly-close'
ON CONFLICT ("roleId", "permissionId") DO NOTHING;
