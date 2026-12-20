import { SetMetadata } from '@nestjs/common';

export const ALLOW_WITH_TEMPORARY_PASSWORD_KEY = 'allowWithTemporaryPassword';

/**
 * Una ruta que se puede usar con una contraseña temporal (F26·1, D31). Con
 * una, `JwtAuthGuard` da 403 en todas las demás: solo se puede saber quién es
 * uno y cambiarla. Entrar, renovar la sesión y salir son públicas y no pasan
 * por esa revisión.
 */
export const AllowWithTemporaryPassword = (): MethodDecorator & ClassDecorator =>
  SetMetadata(ALLOW_WITH_TEMPORARY_PASSWORD_KEY, true);
