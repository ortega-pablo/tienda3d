import { BadRequestException, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import * as crypto from 'node:crypto';
import { PrismaService } from '@/common/prisma/prisma.service';
import { AuditService } from '@/modules/audit/audit.service';
import { assertNewPassword } from './password-policy';
import { SessionUsers } from './session-users';

/** Mensaje único para todos los fallos de login: no filtra si el mail existe. */
const INVALID_CREDENTIALS = 'Credenciales inválidas';
/** Fallidos consecutivos antes de bloquear la cuenta. */
const MAX_FAILED_ATTEMPTS = 8;
/** Duración del bloqueo, en minutos. */
const LOCKOUT_MINUTES = 15;
/** Al cambiar la contraseña, con la cuenta bloqueada por intentos fallidos. */
const TOO_MANY_ATTEMPTS = `Hubo demasiados intentos con una contraseña equivocada: probá de nuevo en ${LOCKOUT_MINUTES} minutos`;

/**
 * El usuario de cada pedido (`req.user`, `@CurrentUser()`). Desde F25·6 (D30)
 * no sale del token: `JwtStrategy` lo lee de la base, con si está activo y los
 * permisos de su rol de ese momento.
 */
export interface AccessPayload {
  sub: string;
  email: string;
  role: string;
  permissions: string[];
  /** Tiene una contraseña temporal: `JwtAuthGuard` solo le deja cambiarla (F26·1). */
  mustChangePassword: boolean;
}

/**
 * Lo que firma el token de acceso: quién es el usuario y la versión de su
 * sesión (`ver`, F26·1), que sube al cambiar la contraseña. Los tokens de
 * antes de F26·1 no la traen y cuentan como 0.
 */
export interface AccessTokenClaims {
  sub: string;
  ver?: number;
}

interface RefreshPayload {
  sub: string;
  jti: string;
  ver?: number;
}

export interface AuthenticatedUser {
  id: string;
  email: string;
  name: string;
  role: string;
  permissions: string[];
  /** El panel lo lleva directo a cambiarla (F26·1). */
  mustChangePassword: boolean;
}

/** Lo que devuelven el login y el cambio de contraseña: el usuario y sus cookies nuevas. */
export interface SessionTokens {
  user: AuthenticatedUser;
  accessToken: string;
  accessExpiresIn: number;
  refreshToken: string;
  refreshExpiresIn: number;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly sessionUsers: SessionUsers,
    private readonly audit: AuditService,
  ) {}

  /**
   * Login con bloqueo por cuenta.
   *
   * El rate limit del throttler es por IP de quien entra (F27·10), y la IP es
   * débil como clave: detrás de NAT el taller comparte la de la oficina, y un
   * atacante puede cambiar de IP. El contador por cuenta no depende de la red — tras
   * MAX_FAILED_ATTEMPTS fallidos consecutivos el usuario queda bloqueado
   * LOCKOUT_MINUTES, cambie de IP quien lo intente.
   *
   * Todas las salidas de error devuelven el MISMO mensaje: si el bloqueo
   * dijera "cuenta bloqueada" y el usuario inexistente dijera otra cosa, el
   * endpoint serviría para enumerar mails registrados.
   */
  async login(email: string, password: string): Promise<SessionTokens> {
    const user = await this.prisma.user.findUnique({
      where: { email },
      include: { role: { include: { permissions: { include: { permission: true } } } } },
    });
    if (!user || !user.isActive) throw new UnauthorizedException(INVALID_CREDENTIALS);

    if (user.lockedUntil && user.lockedUntil > new Date()) {
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }

    const valid = await argon2.verify(user.passwordHash, password);
    if (!valid) {
      await this.registerFailedAttempt(user.id, user.failedLoginAttempts);
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }

    // Login correcto: se limpia el contador y cualquier bloqueo vencido.
    if (user.failedLoginAttempts > 0 || user.lockedUntil) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { failedLoginAttempts: 0, lockedUntil: null },
      });
    }

    const permissions = user.role.permissions.map((rp) => rp.permission.key);
    const authUser: AuthenticatedUser = {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role.name,
      permissions,
      mustChangePassword: user.mustChangePassword,
    };
    const access = await this.signAccess(user.id, user.sessionVersion);
    const refresh = await this.issueRefresh(user.id, user.sessionVersion);

    return {
      user: authUser,
      accessToken: access.token,
      accessExpiresIn: access.expiresIn,
      refreshToken: refresh.token,
      refreshExpiresIn: refresh.expiresIn,
    };
  }

  async refresh(rawToken: string): Promise<{
    accessToken: string;
    accessExpiresIn: number;
    refreshToken: string;
    refreshExpiresIn: number;
  }> {
    const refreshSecret = this.config.getOrThrow<string>('REFRESH_SECRET');
    let payload: RefreshPayload;
    try {
      payload = await this.jwt.verifyAsync<RefreshPayload>(rawToken, { secret: refreshSecret });
    } catch {
      throw new UnauthorizedException('Refresh inválido');
    }

    const tokenHash = this.hash(rawToken);
    const stored = await this.prisma.refreshToken.findUnique({ where: { tokenHash } });
    if (!stored || stored.id !== payload.jti || stored.userId !== payload.sub) {
      throw new UnauthorizedException('Refresh inválido');
    }
    if (stored.revokedAt) throw new UnauthorizedException('Refresh revocado');
    if (stored.expiresAt < new Date()) throw new UnauthorizedException('Refresh expirado');

    // Un usuario desactivado no renueva la sesión.
    const user = await this.sessionUsers.get(payload.sub);
    if (!user) throw new UnauthorizedException('Usuario inactivo');
    // Ni uno que cambió la contraseña desde otra sesión (F26·1). Sus refresh ya
    // están revocados; esto cubre el que se emitió mientras se cambiaba.
    if ((payload.ver ?? 0) !== user.sessionVersion) {
      throw new UnauthorizedException('Refresh revocado');
    }

    // Rotate: revoke old, issue new
    await this.prisma.refreshToken.update({
      where: { id: stored.id },
      data: { revokedAt: new Date() },
    });

    const access = await this.signAccess(user.id, user.sessionVersion);
    const newRefresh = await this.issueRefresh(user.id, user.sessionVersion);

    return {
      accessToken: access.token,
      accessExpiresIn: access.expiresIn,
      refreshToken: newRefresh.token,
      refreshExpiresIn: newRefresh.expiresIn,
    };
  }

  async logout(rawRefresh: string | undefined): Promise<void> {
    if (!rawRefresh) return;
    const tokenHash = this.hash(rawRefresh);
    await this.prisma.refreshToken
      .update({ where: { tokenHash }, data: { revokedAt: new Date() } })
      .catch(() => undefined);
  }

  /** `/auth/me`: lo mismo que ve la API en el pedido, que ya lo leyó `JwtStrategy`. */
  async getCurrentUser(userId: string): Promise<AuthenticatedUser> {
    const user = await this.sessionUsers.get(userId);
    if (!user) throw new UnauthorizedException('Usuario inactivo');
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      permissions: [...user.permissions],
      mustChangePassword: user.mustChangePassword,
    };
  }

  /**
   * Cada usuario cambia la suya, con la actual (F26·1, D31); si es temporal,
   * con la temporal. Una actual equivocada suma un intento fallido como en el
   * login, así no sirve para adivinarla desde una sesión abierta, y con la
   * cuenta bloqueada no se cambia.
   *
   * Cierra todas las sesiones del usuario: sube la versión de la sesión, que
   * invalida al instante los tokens de acceso y de renovación emitidos antes,
   * y revoca los refresh. La sesión desde la que se cambia sigue con los
   * tokens nuevos que devuelve, que el controller pone en las cookies.
   */
  async changeOwnPassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
  ): Promise<SessionTokens> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || !user.isActive) throw new UnauthorizedException('Usuario inactivo');
    if (user.lockedUntil && user.lockedUntil > new Date()) {
      throw new BadRequestException(TOO_MANY_ATTEMPTS);
    }
    if (!(await argon2.verify(user.passwordHash, currentPassword))) {
      await this.registerFailedAttempt(user.id, user.failedLoginAttempts);
      throw new BadRequestException('La contraseña actual no es correcta');
    }
    assertNewPassword(newPassword, user.email);
    if (await argon2.verify(user.passwordHash, newPassword)) {
      throw new BadRequestException('La contraseña nueva tiene que ser distinta de la actual');
    }

    const passwordHash = await argon2.hash(newPassword);
    const [updated] = await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: {
          passwordHash,
          mustChangePassword: false,
          sessionVersion: { increment: 1 },
          failedLoginAttempts: 0,
          lockedUntil: null,
        },
        select: { sessionVersion: true },
      }),
      this.prisma.refreshToken.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);
    this.sessionUsers.clear();
    await this.audit.record({
      actorId: userId,
      entity: 'User',
      entityId: userId,
      action: user.mustChangePassword ? 'replace-temporary-password' : 'change-password',
    });

    const access = await this.signAccess(userId, updated.sessionVersion);
    const refresh = await this.issueRefresh(userId, updated.sessionVersion);
    return {
      user: await this.getCurrentUser(userId),
      accessToken: access.token,
      accessExpiresIn: access.expiresIn,
      refreshToken: refresh.token,
      refreshExpiresIn: refresh.expiresIn,
    };
  }

  private async signAccess(
    userId: string,
    sessionVersion: number,
  ): Promise<{ token: string; expiresIn: number }> {
    const expiresIn = this.parseExpiry(this.config.get<string>('JWT_EXPIRES_IN', '15m'));
    // Sin permisos: la API los lee de la base en cada pedido (F25·6).
    const claims: AccessTokenClaims = { sub: userId, ver: sessionVersion };
    const token = await this.jwt.signAsync(claims, { expiresIn });
    return { token, expiresIn };
  }

  private async issueRefresh(
    userId: string,
    sessionVersion: number,
  ): Promise<{ token: string; expiresIn: number }> {
    const refreshSecret = this.config.getOrThrow<string>('REFRESH_SECRET');
    const expiresIn = this.parseExpiry(this.config.get<string>('REFRESH_EXPIRES_IN', '7d'));
    const expiresAt = new Date(Date.now() + expiresIn * 1000);

    // Pre-create the record so we have its id (jti) to embed in the token.
    const placeholder = await this.prisma.refreshToken.create({
      data: { userId, tokenHash: crypto.randomUUID(), expiresAt },
    });
    const payload: RefreshPayload = { sub: userId, jti: placeholder.id, ver: sessionVersion };
    const token = await this.jwt.signAsync(payload, { secret: refreshSecret, expiresIn });
    await this.prisma.refreshToken.update({
      where: { id: placeholder.id },
      data: { tokenHash: this.hash(token) },
    });
    return { token, expiresIn };
  }

  /**
   * Suma un intento fallido y bloquea la cuenta al llegar al máximo.
   * Best-effort: si la escritura falla no se convierte un 401 en un 500.
   */
  private async registerFailedAttempt(userId: string, current: number): Promise<void> {
    const attempts = current + 1;
    const locked = attempts >= MAX_FAILED_ATTEMPTS;
    await this.prisma.user
      .update({
        where: { id: userId },
        data: {
          failedLoginAttempts: locked ? 0 : attempts,
          lockedUntil: locked ? new Date(Date.now() + LOCKOUT_MINUTES * 60_000) : null,
        },
      })
      .catch(() => undefined);
  }

  private hash(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  private parseExpiry(value: string): number {
    // Accepts '15m', '7d', '3600' (seconds)
    const m = value.match(/^(\d+)([smhd])?$/);
    if (!m || !m[1]) return 900;
    const n = Number(m[1]);
    switch (m[2]) {
      case 's':
        return n;
      case 'm':
        return n * 60;
      case 'h':
        return n * 3600;
      case 'd':
        return n * 86400;
      default:
        return n;
    }
  }
}
