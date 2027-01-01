import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { MaterialType, MaterialUnit } from '@prisma/client';
import type { RemovalResultDto } from '@tienda3d/shared';
import { z } from 'zod';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { AffectsPrices } from '@/common/price-inputs/affects-prices.decorator';
import { MARGINS_PERMISSION, Permissions } from '@/common/decorators/permissions.decorator';
import { PermissionsGuard } from '@/common/guards/permissions.guard';
import { ZodValidation } from '@/common/pipes/zod-validation.pipe';
import type { AccessPayload } from '../auth/auth.service';
import { assertCanChangeMargins } from '../pricing/margins';
import {
  MATERIAL_COST_FIELDS,
  MaterialsService,
  materialWithoutCost,
  type MaterialDto,
} from './materials.service';
import { queryBoolean } from '@/common/utils/query-boolean';

const inputSchema = z.object({
  name: z.string().min(1).max(160),
  sku: z.string().max(60).nullable().optional(),
  type: z.nativeEnum(MaterialType),
  unit: z.nativeEnum(MaterialUnit),
  parentId: z.string().nullable().optional(),
  brand: z.string().max(80).nullable().optional(),
  color: z.string().max(80).nullable().optional(),
  colorHex: z
    .string()
    .regex(/^#[0-9A-Fa-f]{6}$/)
    .nullable()
    .optional(),
  densityGCm3: z.number().positive().nullable().optional(),
  wastePct: z.number().min(0).max(100).optional(),
  /**
   * Logic C v3 — % aplicado sobre el costo bruto del insumo para cubrir
   * reposición de stock. No es ganancia. Cap a 500% por si alguien necesita
   * cubrir importaciones con costo de oportunidad alto.
   */
  replenishmentMarkupPct: z.number().min(0).max(500).optional(),
  /** El stock inicial: solo al darlo de alta, y queda como su primer movimiento (F27·3). */
  currentStock: z.number().min(0).optional(),
  minStock: z.number().min(0).optional(),
  lowStockAlert: z.boolean().optional(),
  notes: z.string().max(2000).nullable().optional(),
  imageUrl: z.string().url().nullable().optional(),
});

/**
 * El stock de un insumo cambia solo con un movimiento (F27·3): con "Ajustar
 * stock" (`stock-adjust`, que pide `stock:write`) o, al darlo de alta, con su
 * stock inicial. Editar el insumo no lo toca, así tampoco pisa un consumo que
 * pasó con el formulario abierto: si el pedido lo trae, es un 400.
 */
export const STOCK_NOT_EDITABLE =
  'El stock actual no se cambia al editar el insumo: usá «Ajustar stock», que deja el movimiento en el historial.';

const updateSchema = inputSchema
  .omit({ currentStock: true })
  .partial()
  .extend({
    isActive: z.boolean().optional(),
    currentStock: z.undefined({ errorMap: () => ({ message: STOCK_NOT_EDITABLE }) }).optional(),
  });

const stockAdjustSchema = z.object({
  delta: z.number(),
  notes: z.string().max(2000).nullable().optional(),
});

const listQuerySchema = z.object({
  type: z.nativeEnum(MaterialType).optional(),
  activeOnly: queryBoolean.optional(),
});

/**
 * El precio vigente y el recargo de reabastecimiento de un insumo salen y se
 * cargan solo con "Ver costos y márgenes" (F25·8, D26). Sin él, se da de alta y
 * se edita un insumo sin esos valores y se mueve su stock por cantidad.
 */
const canSeeMargins = (user: AccessPayload) => user.permissions.includes(MARGINS_PERMISSION);
const forUser = (material: MaterialDto, user: AccessPayload) =>
  canSeeMargins(user) ? material : materialWithoutCost(material);

@UseGuards(PermissionsGuard)
@Controller('materials')
export class MaterialsController {
  constructor(private readonly materials: MaterialsService) {}

  @Permissions('material:read')
  @Get()
  async list(
    @Query(ZodValidation(listQuerySchema)) query: z.infer<typeof listQuerySchema>,
    @CurrentUser() user: AccessPayload,
  ) {
    const materials = await this.materials.list(query);
    return canSeeMargins(user) ? materials : materials.map(materialWithoutCost);
  }

  @Permissions('material:read')
  @Get(':id')
  async get(@Param('id') id: string, @CurrentUser() user: AccessPayload) {
    return forUser(await this.materials.get(id), user);
  }

  @Permissions('material:write')
  @Post()
  async create(
    @Body(ZodValidation(inputSchema)) body: z.infer<typeof inputSchema>,
    @CurrentUser() user: AccessPayload,
  ) {
    assertCanChangeMargins(body, MATERIAL_COST_FIELDS, canSeeMargins(user));
    // El stock inicial deja un movimiento, como "Ajustar stock": lo carga quien
    // puede ajustar el stock (F27·3).
    if (body.currentStock && !user.permissions.includes('stock:write')) {
      throw new ForbiddenException('Permiso requerido: stock:write');
    }
    return forUser(await this.materials.create(body, user.sub), user);
  }

  @Permissions('material:write')
  @AffectsPrices('Insumo editado')
  @Patch(':id')
  async update(
    @Param('id') id: string,
    @Body(ZodValidation(updateSchema)) body: z.infer<typeof updateSchema>,
    @CurrentUser() user: AccessPayload,
  ) {
    assertCanChangeMargins(body, MATERIAL_COST_FIELDS, canSeeMargins(user));
    return forUser(await this.materials.update(id, body, user.sub), user);
  }

  // 200 con lo que pasó: con historia queda inactivo (F27·4). Eliminado o
  // desactivado, un insumo (un color) deja de valer para la tienda: el recálculo
  // le avisa (F27·14).
  @Permissions('material:write')
  @AffectsPrices('Insumo eliminado o desactivado')
  @Delete(':id')
  remove(@Param('id') id: string, @CurrentUser() user: AccessPayload): Promise<RemovalResultDto> {
    return this.materials.remove(id, user.sub);
  }

  // Un movimiento de stock es por cantidad: no lleva costo ni toca el precio
  // del insumo, así que no pide "Ver costos y márgenes" (F25·8).
  @Permissions('stock:write')
  @Post(':id/stock-adjust')
  async adjustStock(
    @Param('id') id: string,
    @Body(ZodValidation(stockAdjustSchema)) body: z.infer<typeof stockAdjustSchema>,
    @CurrentUser() user: AccessPayload,
  ) {
    const material = await this.materials.adjustStock(id, user.sub, body.delta, body.notes ?? null);
    return forUser(material, user);
  }
}
