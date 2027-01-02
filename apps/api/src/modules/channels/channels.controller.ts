import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { ChannelKind, InvoiceType, TaxMode } from '@prisma/client';
import type { RemovalResultDto } from '@tienda3d/shared';
import { z } from 'zod';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { AffectsPrices } from '@/common/price-inputs/affects-prices.decorator';
import { Permissions } from '@/common/decorators/permissions.decorator';
import { PermissionsGuard } from '@/common/guards/permissions.guard';
import { ZodValidation } from '@/common/pipes/zod-validation.pipe';
import type { AccessPayload } from '../auth/auth.service';
import { ChannelsService } from './channels.service';

const createSchema = z.object({
  name: z.string().min(1).max(60),
  slug: z
    .string()
    .min(1)
    .max(40)
    .regex(/^[a-z0-9-]+$/),
  icon: z.string().max(8).nullable().optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
  kind: z.nativeEnum(ChannelKind).default(ChannelKind.CUSTOM),
  commissionPct: z.number().min(0).max(100),
  withInvoiceDefault: z.boolean().optional(),
  taxMode: z.nativeEnum(TaxMode),
  unifiedRegimePct: z.number().min(0).max(100).nullable().optional(),
  iibbPct: z.number().min(0).max(100).nullable().optional(),
  appliesIva: z.boolean().optional(),
  defaultInvoiceType: z.nativeEnum(InvoiceType).optional(),
  retentionIvaPct: z.number().min(0).max(100).nullable().optional(),
  retentionIibbPct: z.number().min(0).max(100).nullable().optional(),
  retentionIncomePct: z.number().min(0).max(100).nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
});

/**
 * Sin el valor por defecto de `kind`: zod 4 aplica los `.default()` dentro de
 * `.partial()`, y un PATCH que no trae `kind` lo pisaría con CUSTOM.
 */
export const updateSchema = createSchema.extend({ kind: z.nativeEnum(ChannelKind) }).partial();

@UseGuards(PermissionsGuard)
@Controller('channels')
export class ChannelsController {
  constructor(private readonly channels: ChannelsService) {}

  @Permissions('channel:read')
  @Get()
  list() {
    return this.channels.list();
  }

  @Permissions('channel:read')
  @Get(':id/impact')
  impact(@Param('id') id: string) {
    return this.channels.impact(id);
  }

  @Permissions('channel:write')
  @Post()
  create(
    @Body(ZodValidation(createSchema)) body: z.infer<typeof createSchema>,
    @CurrentUser() user: AccessPayload,
  ) {
    return this.channels.create(body, user.sub);
  }

  @Permissions('channel:write')
  @AffectsPrices('Canal de venta')
  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body(ZodValidation(updateSchema)) body: z.infer<typeof updateSchema>,
    @CurrentUser() user: AccessPayload,
  ) {
    return this.channels.update(id, body, user.sub);
  }

  // 200 con lo que pasó: con cotizaciones queda inactivo (F27·4). Eliminado o
  // desactivado, sus precios dejan de valer: el recálculo avisa a la tienda (F27·14).
  @Permissions('channel:write')
  @AffectsPrices('Canal eliminado o desactivado')
  @Delete(':id')
  remove(@Param('id') id: string, @CurrentUser() user: AccessPayload): Promise<RemovalResultDto> {
    return this.channels.remove(id, user.sub);
  }
}
