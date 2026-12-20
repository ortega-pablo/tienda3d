import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import * as argon2 from 'argon2';
import { PrismaService } from '@/common/prisma/prisma.service';
import { AuditService } from '@/modules/audit/audit.service';
import { assertNewPassword } from '../auth/password-policy';
import { SessionUsers } from '../auth/session-users';

export interface UserListItem {
  id: string;
  email: string;
  name: string;
  isActive: boolean;
  /** Tiene una contraseña temporal que todavía no cambió (F26·1). */
  mustChangePassword: boolean;
  role: { id: string; name: string };
  createdAt: Date;
}

const LIST_SELECT = {
  id: true,
  email: true,
  name: true,
  isActive: true,
  mustChangePassword: true,
  createdAt: true,
  role: { select: { id: true, name: true } },
} as const;

/**
 * Cada cambio de un usuario borra lo que la API recuerda de las sesiones
 * (`SessionUsers`, F25·6): un cambio de rol o una desactivación vale desde su
 * pedido siguiente.
 */
@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessionUsers: SessionUsers,
    private readonly audit: AuditService,
  ) {}

  async list(): Promise<UserListItem[]> {
    return this.prisma.user.findMany({
      orderBy: { createdAt: 'asc' },
      select: LIST_SELECT,
    });
  }

  async create(input: {
    email: string;
    name: string;
    password: string;
    roleId: string;
  }): Promise<UserListItem> {
    const exists = await this.prisma.user.findUnique({ where: { email: input.email } });
    if (exists) throw new ConflictException('Email ya registrado');

    const role = await this.prisma.role.findUnique({ where: { id: input.roleId } });
    if (!role) throw new NotFoundException('Rol inexistente');

    const passwordHash = await argon2.hash(input.password);
    const user = await this.prisma.user.create({
      data: {
        email: input.email,
        name: input.name,
        passwordHash,
        roleId: input.roleId,
      },
      select: LIST_SELECT,
    });
    this.sessionUsers.clear();
    return user;
  }

  async update(
    id: string,
    input: { name?: string; roleId?: string; isActive?: boolean },
  ): Promise<UserListItem> {
    if (input.roleId) {
      const role = await this.prisma.role.findUnique({ where: { id: input.roleId } });
      if (!role) throw new NotFoundException('Rol inexistente');
    }
    const user = await this.prisma.user
      .update({
        where: { id },
        data: input,
        select: LIST_SELECT,
      })
      .catch(() => {
        throw new NotFoundException('Usuario inexistente');
      });
    // Desactivar cierra sus sesiones: si se lo vuelve a activar, tiene que ingresar de nuevo.
    if (input.isActive === false) {
      await this.prisma.refreshToken.updateMany({
        where: { userId: id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }
    this.sessionUsers.clear();
    return user;
  }

  /**
   * El admin le pone una contraseña temporal (F26·1, D31): al entrar con ella,
   * la API solo le deja cambiarla. Cierra todas sus sesiones al instante (sube
   * la versión de la sesión, que invalida sus tokens, y revoca los refresh) y
   * borra los intentos fallidos y el bloqueo, que eran contra la anterior. Sin
   * mails (D10): el admin se la pasa a la persona.
   */
  async setTemporaryPassword(id: string, password: string, actorId: string): Promise<void> {
    const user = await this.prisma.user.findUnique({ where: { id }, select: { email: true } });
    if (!user) throw new NotFoundException('Usuario inexistente');
    assertNewPassword(password, user.email);

    const passwordHash = await argon2.hash(password);
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id },
        data: {
          passwordHash,
          mustChangePassword: true,
          sessionVersion: { increment: 1 },
          failedLoginAttempts: 0,
          lockedUntil: null,
        },
      }),
      this.prisma.refreshToken.updateMany({
        where: { userId: id, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);
    this.sessionUsers.clear();
    await this.audit.record({
      actorId,
      entity: 'User',
      entityId: id,
      action: 'set-temporary-password',
    });
  }
}
