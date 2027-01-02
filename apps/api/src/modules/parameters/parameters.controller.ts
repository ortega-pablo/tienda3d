import { Body, Controller, Get, Patch, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { AffectsPrices } from '@/common/price-inputs/affects-prices.decorator';
import { MARGINS_PERMISSION, Permissions } from '@/common/decorators/permissions.decorator';
import { PermissionsGuard } from '@/common/guards/permissions.guard';
import { ZodValidation } from '@/common/pipes/zod-validation.pipe';
import type { AccessPayload } from '../auth/auth.service';
import { MachineHourService } from '../machines/machine-hour.service';
import { assertCanChangeMargins } from '../pricing/margins';
import {
  ParametersService,
  costParameterKeys,
  parametersWithoutMargins,
} from './parameters.service';

const patchSchema = z.object({
  values: z.record(z.string(), z.string()),
});

/**
 * Los parámetros de costo salen y se cambian solo con "Ver costos y márgenes"
 * (F25·8, D26). El operador conserva `parameter:read` (F25·1) para lo que leen
 * el cotizador de llaveros y Canales.
 */
const canSeeMargins = (user: AccessPayload) => user.permissions.includes(MARGINS_PERMISSION);

@UseGuards(PermissionsGuard)
@Controller('parameters')
export class ParametersController {
  constructor(
    private readonly params: ParametersService,
    private readonly machineHour: MachineHourService,
  ) {}

  @Permissions('parameter:read')
  @Get()
  async list(@CurrentUser() user: AccessPayload) {
    const params = await this.params.list();
    return canSeeMargins(user) ? params : parametersWithoutMargins(params);
  }

  // La hora-máquina es todo costo: pide además "Ver costos y márgenes" (F25·8).
  @Permissions('parameter:read', MARGINS_PERMISSION)
  @Get('machine-hour')
  machineHourCost() {
    return this.machineHour.computeActive();
  }

  @Permissions('parameter:write')
  @AffectsPrices('Parámetros globales')
  @Patch()
  async update(
    @Body(ZodValidation(patchSchema)) body: z.infer<typeof patchSchema>,
    @CurrentUser() user: AccessPayload,
  ) {
    const margins = canSeeMargins(user);
    // Un parámetro de costo en el pedido, sin el permiso: 403 y no se guarda nada.
    assertCanChangeMargins(body.values, costParameterKeys(body.values), margins);
    const params = await this.params.update(body.values, user.sub);
    return margins ? params : parametersWithoutMargins(params);
  }
}
