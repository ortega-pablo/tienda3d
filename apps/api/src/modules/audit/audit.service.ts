import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuditActorDto, AuditEntity, AuditLogDto } from '@tienda3d/shared';
import { PrismaService } from '@/common/prisma/prisma.service';

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Best-effort audit recorder. Failures here must NOT break the calling
   * operation, so all errors are logged and swallowed.
   *
   * `entity` es una de `AUDIT_ENTITY_LABELS` (`@tienda3d/shared`): así toda
   * entidad que se registra tiene su nombre y su opción en el filtro de la
   * pantalla (F27·8).
   */
  async record(input: {
    actorId: string | null;
    entity: AuditEntity;
    entityId: string;
    action: string;
    before?: unknown;
    after?: unknown;
  }): Promise<void> {
    try {
      await this.prisma.auditLog.create({
        data: {
          actorId: input.actorId,
          entity: input.entity,
          entityId: input.entityId,
          action: input.action,
          before: this.toJson(input.before),
          after: this.toJson(input.after),
        },
      });
    } catch (err) {
      this.logger.warn({ err }, 'Audit record failed');
    }
  }

  /**
   * Las últimas entradas, de una entidad o de un usuario si se pide. Tal como
   * se guardaron: lo que quien pide no puede ver lo saca el controller
   * (`auditLogForViewer`).
   */
  async list(filters: {
    entity?: string;
    actorId?: string;
    limit?: number;
  }): Promise<AuditLogDto<Date>[]> {
    const logs = await this.prisma.auditLog.findMany({
      where: {
        ...(filters.entity && { entity: filters.entity }),
        ...(filters.actorId && { actorId: filters.actorId }),
      },
      // El id desempata dos cambios del mismo milisegundo: los cuid crecen con el tiempo.
      orderBy: [{ at: 'desc' }, { id: 'desc' }],
      take: filters.limit ?? 100,
      include: { actor: { select: { name: true } } },
    });
    return logs.map((l) => ({
      id: l.id,
      actorId: l.actorId,
      actorName: l.actor?.name ?? null,
      entity: l.entity,
      entityId: l.entityId,
      action: l.action,
      before: l.before,
      after: l.after,
      redacted: false,
      at: l.at,
    }));
  }

  /**
   * Quienes tienen algún cambio en la auditoría, por nombre: las opciones del
   * filtro "Usuario" de la pantalla (F27·8). Están también los desactivados,
   * porque sus cambios siguen ahí.
   */
  async actors(): Promise<AuditActorDto[]> {
    return this.prisma.user.findMany({
      where: { auditLogs: { some: {} } },
      select: { id: true, name: true, email: true },
      orderBy: [{ name: 'asc' }, { email: 'asc' }],
    });
  }

  private toJson(value: unknown): Prisma.InputJsonValue | typeof Prisma.JsonNull {
    if (value === undefined || value === null) return Prisma.JsonNull;
    return value as Prisma.InputJsonValue;
  }
}
