import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '@/modules/audit/audit.service';
import { PrismaService } from '@/common/prisma/prisma.service';
import { SessionUsers } from '../auth/session-users';

export interface RoleDto {
  id: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  permissions: string[];
  userCount: number;
}

/**
 * Cada cambio de un rol o de sus permisos borra lo que la API recuerda de las
 * sesiones (`SessionUsers`, F25·6): vale desde el pedido siguiente de cada
 * usuario con ese rol.
 */
@Injectable()
export class RolesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly sessionUsers: SessionUsers,
  ) {}

  async list(): Promise<RoleDto[]> {
    const roles = await this.prisma.role.findMany({
      orderBy: { name: 'asc' },
      include: {
        permissions: { include: { permission: true } },
        _count: { select: { users: true } },
      },
    });
    return roles.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      isSystem: r.isSystem,
      permissions: r.permissions.map((rp) => rp.permission.key),
      userCount: r._count.users,
    }));
  }

  async listPermissions(): Promise<{ key: string; description: string | null }[]> {
    return this.prisma.permission.findMany({
      orderBy: { key: 'asc' },
      select: { key: true, description: true },
    });
  }

  async create(input: { name: string; description?: string }): Promise<RoleDto> {
    const exists = await this.prisma.role.findUnique({ where: { name: input.name } });
    if (exists) throw new BadRequestException('Ya existe un rol con ese nombre');
    const role = await this.prisma.role.create({
      data: { name: input.name, description: input.description, isSystem: false },
    });
    this.sessionUsers.clear();
    return {
      id: role.id,
      name: role.name,
      description: role.description,
      isSystem: role.isSystem,
      permissions: [],
      userCount: 0,
    };
  }

  async update(
    id: string,
    input: { name?: string; description?: string | null },
  ): Promise<RoleDto> {
    const role = await this.prisma.role.findUnique({ where: { id } });
    if (!role) throw new NotFoundException('Rol inexistente');
    const newName = input.name !== undefined && input.name !== role.name ? input.name : null;
    if (newName !== null) {
      // El seed y las migraciones encuentran a admin, operator y viewer por su
      // nombre: renombrado, el seed volvería a crear el rol con todos sus permisos.
      if (role.isSystem) {
        throw new BadRequestException(
          `"${role.name}" es un rol del sistema y no se renombra: el sistema lo reconoce por su nombre.`,
        );
      }
      const taken = await this.prisma.role.findUnique({ where: { name: newName } });
      if (taken) throw new BadRequestException('Ya existe un rol con ese nombre');
    }
    await this.prisma.role.update({ where: { id }, data: input });
    this.sessionUsers.clear();
    const list = await this.list();
    return list.find((r) => r.id === id) as RoleDto;
  }

  async setPermissions(
    roleId: string,
    permissionKeys: string[],
    actorId: string,
  ): Promise<RoleDto> {
    const role = await this.prisma.role.findUnique({
      where: { id: roleId },
      include: { permissions: { include: { permission: true } } },
    });
    if (!role) throw new NotFoundException('Rol inexistente');

    const perms = await this.prisma.permission.findMany({
      where: { key: { in: permissionKeys } },
    });
    if (perms.length !== permissionKeys.length) {
      throw new BadRequestException('Una o más claves de permiso son inválidas');
    }

    const before = role.permissions.map((rp) => rp.permission.key).sort();
    const after = [...permissionKeys].sort();

    await this.prisma.$transaction([
      this.prisma.rolePermission.deleteMany({ where: { roleId } }),
      this.prisma.rolePermission.createMany({
        data: perms.map((p) => ({ roleId, permissionId: p.id })),
      }),
    ]);
    this.sessionUsers.clear();

    await this.audit.record({
      actorId,
      entity: 'Role',
      entityId: roleId,
      action: 'set-permissions',
      before: { permissions: before },
      after: { permissions: after },
    });

    const list = await this.list();
    return list.find((r) => r.id === roleId) as RoleDto;
  }

  async remove(id: string): Promise<void> {
    const role = await this.prisma.role.findUnique({
      where: { id },
      include: { _count: { select: { users: true } } },
    });
    if (!role) throw new NotFoundException('Rol inexistente');
    if (role.isSystem) {
      throw new BadRequestException(`"${role.name}" es un rol del sistema y no se borra.`);
    }
    // Cuentan también los usuarios desactivados: siguen teniendo el rol.
    const users = role._count.users;
    if (users > 0) {
      throw new BadRequestException(
        users === 1
          ? `"${role.name}" lo tiene 1 usuario: pasalo a otro rol en Usuarios y después borralo.`
          : `"${role.name}" lo tienen ${users} usuarios: pasalos a otro rol en Usuarios y después borralo.`,
      );
    }
    await this.prisma.role.delete({ where: { id } });
    this.sessionUsers.clear();
  }
}
