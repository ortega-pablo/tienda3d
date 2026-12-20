import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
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
import { CategoriesService, categoryWithoutMargins } from './categories.service';
import { CategoryTiersService, tiersWithoutMargins } from './category-tiers.service';
import { queryBoolean } from '@/common/utils/query-boolean';

const inputSchema = z.object({
  name: z.string().min(1).max(120),
  slug: z.string().max(120).optional(),
  icon: z.string().max(80).nullable().optional(),
  parentId: z.string().nullable().optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().min(0).optional(),
  notes: z.string().max(2000).nullable().optional(),
  baseMarkupPct: z.number().min(0).max(10000).nullable().optional(),
});

const updateSchema = inputSchema.partial();

const listQuerySchema = z.object({
  activeOnly: queryBoolean.optional(),
  /** Si flat=true devuelve listado plano sin anidar children. */
  flat: queryBoolean.optional(),
});

const tiersQuerySchema = z.object({
  channelId: z.string().min(1),
});

const tierItemSchema = z.object({
  minQty: z.number().int().min(1),
  maxQty: z.number().int().min(1).nullable(),
  markupPct: z.number().min(0).max(10000),
  notes: z.string().max(1000).nullable().optional(),
});

const replaceTiersSchema = z.object({
  channelId: z.string().min(1),
  tiers: z.array(tierItemSchema),
});

/**
 * El markup base y el de cada escala salen y se cargan solo con "Ver costos y
 * márgenes" (F25·8, D26). Sin él, se da de alta y se edita una categoría sin
 * markup base; lo carga después quien tiene el permiso.
 */
const canSeeMargins = (user: AccessPayload) => user.permissions.includes(MARGINS_PERMISSION);
const MARGIN_FIELDS = ['baseMarkupPct'] as const;

@UseGuards(PermissionsGuard)
@Controller('categories')
export class CategoriesController {
  constructor(
    private readonly categories: CategoriesService,
    private readonly tiers: CategoryTiersService,
  ) {}

  @Permissions('category:read')
  @Get()
  async list(
    @Query(ZodValidation(listQuerySchema)) query: z.infer<typeof listQuerySchema>,
    @CurrentUser() user: AccessPayload,
  ) {
    const categories = query.flat
      ? await this.categories.listFlat({ activeOnly: query.activeOnly })
      : await this.categories.listTree({ activeOnly: query.activeOnly });
    return canSeeMargins(user) ? categories : categories.map(categoryWithoutMargins);
  }

  @Permissions('category:read')
  @Get(':id')
  async get(@Param('id') id: string, @CurrentUser() user: AccessPayload) {
    const category = await this.categories.get(id);
    return canSeeMargins(user) ? category : categoryWithoutMargins(category);
  }

  @Permissions('category:write')
  @Post()
  async create(
    @Body(ZodValidation(inputSchema)) body: z.infer<typeof inputSchema>,
    @CurrentUser() user: AccessPayload,
  ) {
    const margins = canSeeMargins(user);
    assertCanChangeMargins(body, MARGIN_FIELDS, margins);
    const category = await this.categories.create(body);
    return margins ? category : categoryWithoutMargins(category);
  }

  @Permissions('category:write')
  @AffectsPrices('Markup de categoría')
  @Patch(':id')
  async update(
    @Param('id') id: string,
    @Body(ZodValidation(updateSchema)) body: z.infer<typeof updateSchema>,
    @CurrentUser() user: AccessPayload,
  ) {
    const margins = canSeeMargins(user);
    assertCanChangeMargins(body, MARGIN_FIELDS, margins);
    const category = await this.categories.update(id, body);
    return margins ? category : categoryWithoutMargins(category);
  }

  @Permissions('category:write')
  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id') id: string): Promise<void> {
    await this.categories.remove(id);
  }

  // ----- Tiers de la categoría por canal -----

  /**
   * Tiers efectivos para `(categoryId, channelId)`, marcando si son propios
   * o heredados del padre. Si la categoría no tiene tiers propios ni hereda,
   * `tiers` viene vacío y el caller se apoya en `baseMarkupPct`.
   */
  @Permissions('category:read')
  @Get(':id/tiers')
  async listTiers(
    @Param('id') id: string,
    @Query(ZodValidation(tiersQuerySchema)) query: z.infer<typeof tiersQuerySchema>,
    @CurrentUser() user: AccessPayload,
  ) {
    const resolution = await this.tiers.list(id, query.channelId);
    return canSeeMargins(user) ? resolution : tiersWithoutMargins(resolution);
  }

  /**
   * Reemplaza atómicamente el set de tiers de `(categoryId, channelId)`.
   * Body `tiers: []` borra las propias (vuelve a heredar del padre). Cada
   * escala lleva su markup: pide además "Ver costos y márgenes" (F25·8).
   */
  @Permissions('category:write', MARGINS_PERMISSION)
  @AffectsPrices('Escalas de categoría')
  @Put(':id/tiers')
  replaceTiers(
    @Param('id') id: string,
    @Body(ZodValidation(replaceTiersSchema)) body: z.infer<typeof replaceTiersSchema>,
    @CurrentUser() user: AccessPayload,
  ) {
    return this.tiers.replaceForCategory(id, body.channelId, body.tiers, user.sub);
  }
}
