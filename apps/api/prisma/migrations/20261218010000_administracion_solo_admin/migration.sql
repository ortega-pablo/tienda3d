-- Quien no es admin ve solo lo que usa de Administración (plan de unificación,
-- F25·1, decisión D25). Usuarios, roles, auditoría e integraciones quedan para
-- el admin: el operador y el de solo lectura pierden `user:read` y `audit:read`.
-- El de solo lectura pierde también `parameter:read` (Parámetros y la
-- configuración de llaveros); el operador lo conserva porque el cotizador de
-- llaveros y los canales leen la configuración con él.
--
-- Solo toca los roles de sistema `operator` y `viewer`: un rol creado desde
-- Administración > Roles conserva lo que le dio el admin. El seed hace lo mismo
-- con su lista de revocación (`REVOKED_PERMS`), porque solo agrega permisos.

DELETE FROM "role_permissions" rp
USING "roles" r, "permissions" p
WHERE rp."roleId" = r."id"
  AND rp."permissionId" = p."id"
  AND (
    (r."name" IN ('operator', 'viewer') AND p."key" IN ('user:read', 'audit:read'))
    OR (r."name" = 'viewer' AND p."key" = 'parameter:read')
  );
