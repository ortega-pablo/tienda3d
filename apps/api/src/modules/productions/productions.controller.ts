import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ProductionStatus } from '@prisma/client';
import { z } from 'zod';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { MARGINS_PERMISSION, Permissions } from '@/common/decorators/permissions.decorator';
import { PermissionsGuard } from '@/common/guards/permissions.guard';
import { ZodValidation } from '@/common/pipes/zod-validation.pipe';
import type { AccessPayload } from '../auth/auth.service';
import { ProductionsService, productionWithoutCost } from './productions.service';

const createSchema = z.object({
  productId: z.string().min(1),
  quantity: z.number().positive(),
  filamentOverrides: z.record(z.string(), z.string()).optional(),
  notes: z.string().max(2000).nullable().optional(),
});

const statusSchema = z.object({
  status: z.nativeEnum(ProductionStatus),
});

const previewQuerySchema = z.object({
  productId: z.string().min(1),
  quantity: z.coerce.number().positive(),
});

/**
 * El costo de cada orden sale solo con "Ver costos y márgenes" (F25·7, D26).
 */
const canSeeMargins = (user: AccessPayload) => user.permissions.includes(MARGINS_PERMISSION);

@UseGuards(PermissionsGuard)
@Controller('productions')
export class ProductionsController {
  constructor(private readonly productions: ProductionsService) {}

  @Permissions('production:read')
  @Get()
  async list(@CurrentUser() user: AccessPayload) {
    const orders = await this.productions.list();
    return canSeeMargins(user) ? orders : orders.map(productionWithoutCost);
  }

  @Permissions('production:read')
  @Get('preview')
  preview(@Query(ZodValidation(previewQuerySchema)) query: z.infer<typeof previewQuerySchema>) {
    return this.productions.previewConsumption(query.productId, query.quantity);
  }

  @Permissions('production:read')
  @Get(':id')
  async get(@Param('id') id: string, @CurrentUser() user: AccessPayload) {
    const order = await this.productions.get(id);
    return canSeeMargins(user) ? order : productionWithoutCost(order);
  }

  @Permissions('production:execute')
  @Post()
  async create(
    @Body(ZodValidation(createSchema)) body: z.infer<typeof createSchema>,
    @CurrentUser() user: AccessPayload,
  ) {
    const order = await this.productions.create(body, user.sub);
    return canSeeMargins(user) ? order : productionWithoutCost(order);
  }

  @Permissions('production:execute')
  @Patch(':id/status')
  async setStatus(
    @Param('id') id: string,
    @Body(ZodValidation(statusSchema)) body: z.infer<typeof statusSchema>,
    @CurrentUser() user: AccessPayload,
  ) {
    const order = await this.productions.setStatus(id, body.status, user.sub);
    return canSeeMargins(user) ? order : productionWithoutCost(order);
  }
}
