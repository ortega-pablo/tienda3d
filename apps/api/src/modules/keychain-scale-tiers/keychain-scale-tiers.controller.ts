import { Body, Controller, Get, Param, Patch, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { AffectsPrices } from '@/common/price-inputs/affects-prices.decorator';
import { MARGINS_PERMISSION, Permissions } from '@/common/decorators/permissions.decorator';
import { PermissionsGuard } from '@/common/guards/permissions.guard';
import { ZodValidation } from '@/common/pipes/zod-validation.pipe';
import type { AccessPayload } from '../auth/auth.service';
import {
  KeychainScaleTiersService,
  keychainTierWithoutMargins,
} from './keychain-scale-tiers.service';

const updateSchema = z.object({
  markupPct: z.number().nonnegative(),
});

@UseGuards(PermissionsGuard)
@Controller('keychain-scale-tiers')
export class KeychainScaleTiersController {
  constructor(private readonly tiers: KeychainScaleTiersService) {}

  // El markup de cada escala sale solo con "Ver costos y márgenes" (F25·8, D26).
  @Permissions('parameter:read')
  @Get()
  async list(@CurrentUser() user: AccessPayload) {
    const tiers = await this.tiers.list();
    return user.permissions.includes(MARGINS_PERMISSION)
      ? tiers
      : tiers.map(keychainTierWithoutMargins);
  }

  // Lo único que se cambia es el markup: pide además el permiso (F25·8).
  @Permissions('parameter:write', MARGINS_PERMISSION)
  @AffectsPrices('Escalas de llaveros')
  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body(ZodValidation(updateSchema)) body: z.infer<typeof updateSchema>,
    @CurrentUser() user: AccessPayload,
  ) {
    return this.tiers.updateMarkup(id, body.markupPct, user.sub);
  }
}
