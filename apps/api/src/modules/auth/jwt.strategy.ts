import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { Request } from 'express';
import { ExtractJwt, Strategy } from 'passport-jwt';
import type { AccessPayload, AccessTokenClaims } from './auth.service';
import { SessionUsers } from './session-users';

const ACCESS_COOKIE = 'plastik_access';

function fromCookie(req: Request): string | null {
  const cookies = (req as Request & { cookies?: Record<string, string> }).cookies;
  return cookies?.[ACCESS_COOKIE] ?? null;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    config: ConfigService,
    private readonly sessionUsers: SessionUsers,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromExtractors([
        fromCookie,
        ExtractJwt.fromAuthHeaderAsBearerToken(),
      ]),
      ignoreExpiration: false,
      secretOrKey: config.getOrThrow<string>('JWT_SECRET'),
    });
  }

  /**
   * El token solo dice quién es (F25·6, D30): si sigue activo y qué permisos
   * tiene se lee de la base, así un cambio vale desde el pedido siguiente. Un
   * usuario desactivado recibe 401 aunque su token no haya vencido.
   *
   * Un token emitido antes de un cambio de contraseña trae otra versión de la
   * sesión y también da 401 (F26·1): así se cierran las otras sesiones sin
   * esperar a que venza. Los de antes de F26·1 no la traen y cuentan como 0.
   */
  async validate(claims: AccessTokenClaims): Promise<AccessPayload> {
    const user = await this.sessionUsers.get(claims.sub);
    if (!user) throw new UnauthorizedException('Usuario inactivo');
    if ((claims.ver ?? 0) !== user.sessionVersion) {
      throw new UnauthorizedException('Sesión cerrada');
    }
    return {
      sub: user.id,
      email: user.email,
      role: user.role,
      permissions: [...user.permissions],
      mustChangePassword: user.mustChangePassword,
    };
  }
}
