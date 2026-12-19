-- Un usuario nuevo nace con el rol que se elige (plan de unificación, F25·5,
-- decisión D29). El rol `customer-portal` y los permisos `portal:*` eran del
-- portal del cliente dentro del panel, que nunca se hizo: lo reemplazó el
-- catálogo B2B de la tienda. Ningún endpoint los exigía, pero el rol se ofrecía
-- al crear un usuario y al cambiarle el rol. Se borran los dos.
--
-- Un usuario que tenga el rol queda desactivado y pasa a solo lectura
-- (`viewer`) antes de borrarlo: un admin decide después si lo vuelve a activar
-- y con qué rol. Si quedara alguno con el rol (una base sin `viewer`), la clave
-- foránea de `users` hace fallar el borrado y la migración no se aplica: nunca
-- se borra un usuario.

UPDATE "users" u
SET "roleId" = v."id", "isActive" = false, "updatedAt" = CURRENT_TIMESTAMP
FROM "roles" cp, "roles" v
WHERE u."roleId" = cp."id"
  AND cp."name" = 'customer-portal'
  AND v."name" = 'viewer';

-- Sus permisos se van con él (`role_permissions` se borra en cascada).
DELETE FROM "roles" WHERE "name" = 'customer-portal';

-- Los permisos `portal:*` salen también de cualquier rol armado desde Roles que
-- los tuviera. `customer:portal:manage` ("Habilitar el catálogo en la tienda",
-- F25·4) no empieza con `portal:` y queda.
DELETE FROM "permissions" WHERE "key" LIKE 'portal:%';
