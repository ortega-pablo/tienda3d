import { Body, Controller, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import {
  createUserSchema,
  temporaryPasswordSchema,
  type CreateUserInput,
  type TemporaryPasswordInput,
} from '@tienda3d/shared';
import { z } from 'zod';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { Permissions } from '@/common/decorators/permissions.decorator';
import { PermissionsGuard } from '@/common/guards/permissions.guard';
import { ZodValidation } from '@/common/pipes/zod-validation.pipe';
import type { AccessPayload } from '../auth/auth.service';
import { UsersService } from './users.service';

const updateSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  roleId: z.string().min(1).optional(),
  isActive: z.boolean().optional(),
});

@UseGuards(PermissionsGuard)
@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Permissions('user:read')
  @Get()
  list() {
    return this.users.list();
  }

  /**
   * El alta (F26·8, D50): la contraseña es temporal, con la regla de las demás
   * (`newPasswordSchema`), y el usuario la cambia en su primer ingreso.
   */
  @Permissions('user:manage')
  @Post()
  create(
    @Body(ZodValidation(createUserSchema)) body: CreateUserInput,
    @CurrentUser() actor: AccessPayload,
  ) {
    return this.users.create(body, actor.sub);
  }

  @Permissions('user:manage')
  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body(ZodValidation(updateSchema)) body: z.infer<typeof updateSchema>,
    @CurrentUser() actor: AccessPayload,
  ) {
    return this.users.update(id, body, actor.sub);
  }

  /** "Poner contraseña temporal" (F26·1, D31): obliga a cambiarla al entrar. */
  @Permissions('user:manage')
  @Patch(':id/password')
  async setTemporaryPassword(
    @Param('id') id: string,
    @Body(ZodValidation(temporaryPasswordSchema)) body: TemporaryPasswordInput,
    @CurrentUser() actor: AccessPayload,
  ): Promise<{ ok: true }> {
    await this.users.setTemporaryPassword(id, body.password, actor.sub);
    return { ok: true };
  }

  /** "Desbloquear" (F26·3): quien se equivocó la contraseña 8 veces entra sin esperar. */
  @Permissions('user:manage')
  @Patch(':id/unlock')
  unlock(@Param('id') id: string, @CurrentUser() actor: AccessPayload) {
    return this.users.unlock(id, actor.sub);
  }
}
