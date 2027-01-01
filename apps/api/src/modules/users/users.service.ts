import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import * as argon2 from 'argon2';
import { PrismaService } from '@/common/prisma/prisma.service';
import { auditChanges, type AuditSnapshot } from '@/modules/audit/audit-changes';
import { AuditService } from '@/modules/audit/audit.service';
import { assertNewPassword } from '../auth/password-policy';
import { SessionUsers } from '../auth/session-users';
import { temporaryPasswordWrites } from './temporary-password';

export interface UserListItem {
  id: string;
  email: string;
  name: string;
  isActive: boolean;
  /** Tiene una contraseña temporal que todavía no cambió (F26·1). */
  mustChangePassword: boolean;
  /**
   * Hasta cuándo no puede entrar por equivocarse la contraseña (F26·3), o
   * `null` si puede: un bloqueo que ya venció no cuenta.
   */
  lockedUntil: Date | null;
  role: { id: string; name: string };
  createdAt: Date;
}

const LIST_SELECT = {
  id: true,
  email: true,
  name: true,
  isActive: true,
  mustChangePassword: true,
  lockedUntil: true,
  createdAt: true,
  role: { select: { id: true, name: true } },
} as const;

/**
 * Cómo queda un usuario en la auditoría (F27·8): sus datos, el nombre de su rol
 * y si está activo. Nunca la contraseña, su hash ni las sesiones.
 */
function auditSnapshot(user: UserListItem): AuditSnapshot {
  return { email: user.email, name: user.name, role: user.role.name, isActive: user.isActive };
}

/**
 * La base guarda el último bloqueo aunque haya vencido (lo limpia el próximo
 * login correcto): la lista solo muestra el que sigue en pie.
 */
function toListItem<T extends { lockedUntil: Date | null }>(user: T, now = new Date()): T {
  return user.lockedUntil && user.lockedUntil > now ? user : { ...user, lockedUntil: null };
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
    private readonly audit: AuditService,
  ) {}

  async list(): Promise<UserListItem[]> {
    const users = await this.prisma.user.findMany({
      orderBy: { createdAt: 'asc' },
      select: LIST_SELECT,
    });
    const now = new Date();
    return users.map((user) => toListItem(user, now));
  }

  /**
   * El alta de un usuario (F26·8, D50): la contraseña que carga el admin es
   * temporal, como la de "Poner contraseña temporal" (F26·1): no puede ser el
   * email y queda con `mustChangePassword`, así que en su primer ingreso la API
   * solo le deja cambiarla. Sin mails (D10): el admin se la pasa a la persona.
   */
  async create(
    input: {
      email: string;
      name: string;
      password: string;
      roleId: string;
    },
    actorId: string,
  ): Promise<UserListItem> {
    assertNewPassword(input.password, input.email);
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
        mustChangePassword: true,
        roleId: input.roleId,
      },
      select: LIST_SELECT,
    });
    this.sessionUsers.clear();
    // El alta queda sin la contraseña inicial.
    await this.audit.record({
      actorId,
      entity: 'User',
      entityId: user.id,
      action: 'create',
      after: auditSnapshot(user),
    });
    return toListItem(user);
  }

  /**
   * Cambia el nombre, el rol o si está activo. Queda en la auditoría lo que
   * cambió, con el antes y el después (F27·8).
   */
  async update(
    id: string,
    input: { name?: string; roleId?: string; isActive?: boolean },
    actorId: string,
  ): Promise<UserListItem> {
    if (input.roleId) {
      const role = await this.prisma.role.findUnique({ where: { id: input.roleId } });
      if (!role) throw new NotFoundException('Rol inexistente');
    }
    const before = await this.prisma.user.findUnique({ where: { id }, select: LIST_SELECT });
    if (!before) throw new NotFoundException('Usuario inexistente');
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
    const changes = auditChanges(auditSnapshot(before), auditSnapshot(user), ['email']);
    if (changes) {
      await this.audit.record({
        actorId,
        entity: 'User',
        entityId: id,
        action: 'update',
        ...changes,
      });
    }
    return toListItem(user);
  }

  /**
   * "Desbloquear" (F26·3): borra los intentos fallidos y el bloqueo, así quien
   * se equivocó la contraseña 8 veces vuelve a entrar sin esperar los 15
   * minutos, y le quedan otros 8 intentos. No toca la contraseña ni las
   * sesiones, ni lo que recuerda `SessionUsers`: el bloqueo solo lo miran el
   * login y el cambio de contraseña, que leen la base. Queda en la auditoría
   * con cómo estaba.
   */
  async unlock(id: string, actorId: string): Promise<UserListItem> {
    const before = await this.prisma.user.findUnique({
      where: { id },
      select: { failedLoginAttempts: true, lockedUntil: true },
    });
    if (!before) throw new NotFoundException('Usuario inexistente');

    const user = await this.prisma.user
      .update({
        where: { id },
        data: { failedLoginAttempts: 0, lockedUntil: null },
        select: LIST_SELECT,
      })
      .catch(() => {
        throw new NotFoundException('Usuario inexistente');
      });
    await this.audit.record({ actorId, entity: 'User', entityId: id, action: 'unlock', before });
    return user;
  }

  /**
   * El admin le pone una contraseña temporal (F26·1, D31): al entrar con ella,
   * la API solo le deja cambiarla. Cierra todas sus sesiones al instante (sube
   * la versión de la sesión, que invalida sus tokens, y revoca los refresh) y
   * borra los intentos fallidos y el bloqueo, que eran contra la anterior. Sin
   * mails (D10): el admin se la pasa a la persona. Lo mismo hace el comando que
   * recupera a un admin desde el servidor (F26·2, `temporaryPasswordWrites`).
   */
  async setTemporaryPassword(id: string, password: string, actorId: string): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: { id: true, email: true },
    });
    if (!user) throw new NotFoundException('Usuario inexistente');

    await this.prisma.$transaction(await temporaryPasswordWrites(this.prisma, user, password));
    this.sessionUsers.clear();
    await this.audit.record({
      actorId,
      entity: 'User',
      entityId: id,
      action: 'set-temporary-password',
    });
  }
}
