import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { Permissions } from '@/common/decorators/permissions.decorator';
import { PermissionsGuard } from '@/common/guards/permissions.guard';
import { ZodValidation } from '@/common/pipes/zod-validation.pipe';
import type { AccessPayload } from '../auth/auth.service';
import { AuditService } from './audit.service';
import { auditLogForViewer } from './audit-visibility';

const querySchema = z.object({
  entity: z.string().optional(),
  actorId: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

@UseGuards(PermissionsGuard)
@Controller('audit')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  /**
   * Las últimas entradas, filtradas por entidad y por usuario (F27·8). Sin
   * "Ver costos y márgenes" salen sin los costos y markups, y sin
   * `parameter:write`, sin las notas internas de los productos.
   */
  @Permissions('audit:read')
  @Get()
  async list(
    @Query(ZodValidation(querySchema)) query: z.infer<typeof querySchema>,
    @CurrentUser() user: AccessPayload,
  ) {
    const logs = await this.audit.list(query);
    return logs.map((log) => auditLogForViewer(log, user.permissions));
  }

  /** Quienes tienen cambios registrados: el filtro "Usuario" de la pantalla (F27·8). */
  @Permissions('audit:read')
  @Get('actors')
  actors() {
    return this.audit.actors();
  }
}
