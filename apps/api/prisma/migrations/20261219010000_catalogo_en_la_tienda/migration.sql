-- Habilitar el catálogo en la tienda (plan de unificación, F25·4, decisión D28):
-- abrirle o cerrarle a un cliente su catálogo con precios en la tienda (la
-- casilla "Catálogo en la tienda" de su ficha, `customers.hasPortalAccess`)
-- queda para quien tiene este permiso. Es el `customer:portal:manage` del portal
-- viejo, que no controlaba nada: conserva la clave y toma este nombre.
--
-- De entrada lo tiene solo el admin; se le puede dar a otro rol desde Roles. El
-- seed nunca se lo dio al operador ni al de solo lectura, pero se les saca una
-- sola vez, por si alguien se lo dio cuando no hacía nada. Un rol creado desde
-- Administración > Roles conserva lo que le dio el admin.

INSERT INTO "permissions" ("id", "key", "description")
VALUES (
  'cust_perm_portal_manage',
  'customer:portal:manage',
  'Habilitar el catálogo en la tienda: abrirle o cerrarle a un cliente su catálogo con sus precios en Mi cuenta de la tienda'
)
ON CONFLICT ("key") DO UPDATE SET "description" = EXCLUDED."description";

INSERT INTO "role_permissions" ("roleId", "permissionId")
SELECT r."id", p."id"
FROM "roles" r
CROSS JOIN "permissions" p
WHERE r."name" = 'admin' AND p."key" = 'customer:portal:manage'
ON CONFLICT ("roleId", "permissionId") DO NOTHING;

DELETE FROM "role_permissions" rp
USING "roles" r, "permissions" p
WHERE rp."roleId" = r."id"
  AND rp."permissionId" = p."id"
  AND r."name" IN ('operator', 'viewer')
  AND p."key" = 'customer:portal:manage';
