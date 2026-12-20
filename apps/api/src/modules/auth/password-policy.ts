import { BadRequestException } from '@nestjs/common';

/**
 * Lo que una contraseña nueva no puede ser, además del largo que valida
 * `newPasswordSchema` (`@tienda3d/shared`): ni el email de la persona ni lo
 * que va antes de la arroba, que es lo primero que se prueba. Vale para la que
 * elige cada usuario y para la temporal que pone el admin (F26·1).
 */
export function assertNewPassword(password: string, email: string): void {
  const candidate = password.trim().toLowerCase();
  const mail = email.trim().toLowerCase();
  if (candidate === mail || candidate === mail.split('@')[0]) {
    throw new BadRequestException('La contraseña no puede ser el email');
  }
}
