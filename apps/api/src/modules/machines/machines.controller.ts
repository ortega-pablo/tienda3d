import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { AffectsPrices } from '@/common/price-inputs/affects-prices.decorator';
import { MARGINS_PERMISSION, Permissions } from '@/common/decorators/permissions.decorator';
import { PermissionsGuard } from '@/common/guards/permissions.guard';
import { ZodValidation } from '@/common/pipes/zod-validation.pipe';
import type { AccessPayload } from '../auth/auth.service';
import { assertCanChangeMargins } from '../pricing/margins';
import { MachineHourService } from './machine-hour.service';
import { MACHINE_COST_FIELDS, MachinesService, machineWithoutCost } from './machines.service';

const inputSchema = z.object({
  name: z.string().min(1).max(120),
  acquisitionCost: z.number().nonnegative(),
  residualValue: z.number().nonnegative(),
  usefulLifeHours: z.number().positive(),
  powerW: z.number().nonnegative(),
  annualMaintenance: z.number().nonnegative(),
  annualUsageHours: z.number().positive(),
  notes: z.string().max(2000).nullable().optional(),
});

const updateSchema = inputSchema.partial();

/**
 * El costo de los equipos sale y se carga solo con "Ver costos y márgenes"
 * (F25·8, D26). Dar de alta un equipo pide su costo, así que sin el permiso no
 * se crea; sí se editan el nombre, el consumo, las horas y las notas.
 */
const canSeeMargins = (user: AccessPayload) => user.permissions.includes(MARGINS_PERMISSION);

@UseGuards(PermissionsGuard)
@Controller('machines')
export class MachinesController {
  constructor(
    private readonly machines: MachinesService,
    private readonly hour: MachineHourService,
  ) {}

  @Permissions('machine:read')
  @Get()
  async list(@CurrentUser() user: AccessPayload) {
    const machines = await this.machines.list();
    return canSeeMargins(user) ? machines : machines.map(machineWithoutCost);
  }

  // La hora-máquina es todo costo: pide además "Ver costos y márgenes" (F25·8).
  @Permissions('machine:read', MARGINS_PERMISSION)
  @Get('active/hour-cost')
  hourCost() {
    return this.hour.computeActive();
  }

  // Un equipo nuevo se carga con su costo: pide además el permiso (F25·8).
  @Permissions('machine:write', MARGINS_PERMISSION)
  @AffectsPrices('Máquinas')
  @Post()
  create(@Body(ZodValidation(inputSchema)) body: z.infer<typeof inputSchema>) {
    return this.machines.create(body);
  }

  @Permissions('machine:write')
  @AffectsPrices('Máquinas')
  @Patch(':id')
  async update(
    @Param('id') id: string,
    @Body(ZodValidation(updateSchema)) body: z.infer<typeof updateSchema>,
    @CurrentUser() user: AccessPayload,
  ) {
    const margins = canSeeMargins(user);
    assertCanChangeMargins(body, MACHINE_COST_FIELDS, margins);
    const machine = await this.machines.update(id, body);
    return margins ? machine : machineWithoutCost(machine);
  }

  @Permissions('machine:write')
  @AffectsPrices('Máquinas')
  @Patch(':id/activate')
  async activate(@Param('id') id: string, @CurrentUser() user: AccessPayload) {
    const machine = await this.machines.activate(id);
    return canSeeMargins(user) ? machine : machineWithoutCost(machine);
  }

  @Permissions('machine:write')
  @AffectsPrices('Máquinas')
  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id') id: string): Promise<void> {
    await this.machines.remove(id);
  }
}
