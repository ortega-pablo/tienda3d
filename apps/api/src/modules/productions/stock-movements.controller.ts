import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { MARGINS_PERMISSION, Permissions } from '@/common/decorators/permissions.decorator';
import { PermissionsGuard } from '@/common/guards/permissions.guard';
import { ZodValidation } from '@/common/pipes/zod-validation.pipe';
import type { AccessPayload } from '../auth/auth.service';
import { StockMovementsService, movementWithoutCost } from './stock-movements.service';

const querySchema = z.object({
  materialId: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

@UseGuards(PermissionsGuard)
@Controller('stock-movements')
export class StockMovementsController {
  constructor(private readonly movements: StockMovementsService) {}

  // El costo de cada movimiento sale solo con "Ver costos y márgenes" (F25·8, D26).
  @Permissions('stock:read')
  @Get()
  async list(
    @Query(ZodValidation(querySchema)) query: z.infer<typeof querySchema>,
    @CurrentUser() user: AccessPayload,
  ) {
    const movements = await this.movements.list(query);
    return user.permissions.includes(MARGINS_PERMISSION)
      ? movements
      : movements.map(movementWithoutCost);
  }
}
