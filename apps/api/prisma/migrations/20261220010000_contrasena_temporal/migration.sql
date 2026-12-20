-- Cambiar la contraseña y la contraseña temporal (plan de unificación, F26·1,
-- decisión D31): cada usuario cambia la suya desde su perfil y el admin le pone
-- una temporal desde Usuarios.
--
-- `mustChangePassword`: la contraseña es temporal. Hasta cambiarla, la API solo
-- deja entrar, renovar la sesión, salir, saber quién es y cambiarla.
--
-- `sessionVersion`: sube con cada cambio de contraseña. Los tokens de acceso y
-- de renovación llevan la de cuando se emitieron, y uno con otra deja de valer:
-- así cambiar la contraseña cierra las otras sesiones al instante, sin esperar
-- a que venza el token de acceso. Los tokens de antes no la traen y valen como
-- la 0, la de todos los usuarios al aplicar esta migración.
ALTER TABLE "users"
  ADD COLUMN "mustChangePassword" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "sessionVersion" INTEGER NOT NULL DEFAULT 0;
