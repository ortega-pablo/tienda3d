import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { emailSchema, fieldLabel, type RemovalResultDto } from '@tienda3d/shared';
import { z } from 'zod';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { Permissions } from '@/common/decorators/permissions.decorator';
import { PermissionsGuard } from '@/common/guards/permissions.guard';
import { ZodValidation } from '@/common/pipes/zod-validation.pipe';
import type { AccessPayload } from '../auth/auth.service';
import { SuppliersService } from './suppliers.service';

// Cada campo dice su nombre en el mensaje, en castellano (F27·21): el panel
// muestra solo el mensaje, sin decir de qué campo es.
const createSchema = z.object({
  name: z.string(fieldLabel('el nombre')).min(1).max(160),
  contact: z.string(fieldLabel('el contacto')).max(160).nullable().optional(),
  phone: z.string(fieldLabel('el teléfono')).max(40).nullable().optional(),
  email: emailSchema.nullable().optional(),
  notes: z.string(fieldLabel('las notas')).max(2000).nullable().optional(),
});

const updateSchema = createSchema.partial().extend({
  isActive: z.boolean().optional(),
});

@UseGuards(PermissionsGuard)
@Controller('suppliers')
export class SuppliersController {
  constructor(private readonly suppliers: SuppliersService) {}

  @Permissions('supplier:read')
  @Get()
  list() {
    return this.suppliers.list();
  }

  @Permissions('supplier:write')
  @Post()
  create(
    @Body(ZodValidation(createSchema)) body: z.infer<typeof createSchema>,
    @CurrentUser() user: AccessPayload,
  ) {
    return this.suppliers.create(body, user.sub);
  }

  @Permissions('supplier:write')
  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body(ZodValidation(updateSchema)) body: z.infer<typeof updateSchema>,
    @CurrentUser() user: AccessPayload,
  ) {
    return this.suppliers.update(id, body, user.sub);
  }

  // 200 con lo que pasó: con precios cargados queda inactivo (F27·4).
  @Permissions('supplier:write')
  @Delete(':id')
  remove(@Param('id') id: string, @CurrentUser() user: AccessPayload): Promise<RemovalResultDto> {
    return this.suppliers.remove(id, user.sub);
  }
}
