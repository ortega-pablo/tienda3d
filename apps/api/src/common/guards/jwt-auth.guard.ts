import { ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { PASSWORD_CHANGE_REQUIRED } from '@tienda3d/shared';
import type { Request } from 'express';
import { IS_PUBLIC_KEY } from '@/common/decorators/public.decorator';
import { ALLOW_WITH_TEMPORARY_PASSWORD_KEY } from '@/common/decorators/temporary-password.decorator';
import type { AccessPayload } from '@/modules/auth/auth.service';

/**
 * La sesión de cada pedido, como guard global (`main.ts`). Además de
 * autenticar, es el único lugar que cierra la API a quien tiene una contraseña
 * temporal (F26·1, D31): hasta cambiarla, toda ruta que no esté marcada con
 * `@AllowWithTemporaryPassword()` da 403, tenga o no el permiso.
 */
@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(private readonly reflector: Reflector) {
    super();
  }

  override async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets)) return true;

    // `JwtStrategy` deja en `req.user` lo que leyó de la base en este pedido.
    if (!(await super.canActivate(context))) return false;

    const user = context.switchToHttp().getRequest<Request & { user?: AccessPayload }>().user;
    if (
      user?.mustChangePassword &&
      !this.reflector.getAllAndOverride<boolean>(ALLOW_WITH_TEMPORARY_PASSWORD_KEY, targets)
    ) {
      throw new ForbiddenException({
        message: 'Tu contraseña es temporal: cambiala para seguir',
        reason: PASSWORD_CHANGE_REQUIRED,
      });
    }
    return true;
  }
}
