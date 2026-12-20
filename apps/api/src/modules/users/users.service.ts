import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import * as argon2 from 'argon2';
import { PrismaService } from '@/common/prisma/prisma.service';
import { SessionUsers } from '../auth/session-users';

export interface UserListItem {
  id: string;
  email: string;
  name: string;
  isActive: boolean;
  role: { id: string; name: string };
  createdAt: Date;
}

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
  ) {}

  async list(): Promise<UserListItem[]> {
    return this.prisma.user.findMany({
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        email: true,
        name: true,
        isActive: true,
        createdAt: true,
        role: { select: { id: true, name: true } },
      },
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
      select: {
        id: true,
        email: true,
        name: true,
        isActive: true,
        createdAt: true,
        role: { select: { id: true, name: true } },
      },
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
        select: {
          id: true,
          email: true,
          name: true,
          isActive: true,
          createdAt: true,
          role: { select: { id: true, name: true } },
        },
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

  async changePassword(id: string, newPassword: string): Promise<void> {
    const passwordHash = await argon2.hash(newPassword);
    await this.prisma.user.update({ where: { id }, data: { passwordHash } });
    // Revoke all refresh tokens to force re-login
    await this.prisma.refreshToken.updateMany({
      where: { userId: id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
}
