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
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { AffectsPrices } from '@/common/price-inputs/affects-prices.decorator';
import {
  MARGINS_PERMISSION,
  NO_INVOICE_PERMISSION,
  Permissions,
} from '@/common/decorators/permissions.decorator';
import { PermissionsGuard } from '@/common/guards/permissions.guard';
import { ZodValidation } from '@/common/pipes/zod-validation.pipe';
import type { AccessPayload } from '../auth/auth.service';
import { CostingService } from '../costing/costing.service';
import { pricesWithoutMargins } from '../pricing/margins';
import { withoutNoInvoicePrices } from '../pricing/no-invoice';
import { PricingService } from '../pricing/pricing.service';
import { PRODUCT_NOTES_PERMISSION, ProductsService } from './products.service';

/** Las notas internas del producto solo las ven/editan usuarios admin. */
const NOTES_PERMISSION = PRODUCT_NOTES_PERMISSION;

// Cuando una pieza impresa está cargada, todos sus campos son obligatorios:
// nombre no vacío, gramos > 0, tiempo > 0 y filamento default asignado.
const pieceSchema = z.object({
  id: z.string().optional(),
  name: z.string().min(1, 'El nombre de la pieza es obligatorio').max(120),
  grams: z.number().positive('Los gramos deben ser mayores a 0'),
  printMinutes: z.number().positive('El tiempo de impresión debe ser mayor a 0'),
  defaultFilamentId: z.string().min(1, 'Asigná un filamento a la pieza'),
  sortOrder: z.number().int().optional(),
});

const materialLineSchema = z.object({
  materialId: z.string().min(1),
  quantity: z.number().positive(),
});

const channelLineSchema = z.object({
  channelId: z.string().min(1),
  isEnabled: z.boolean(),
  commissionPct: z.number().min(0).max(100).nullable().optional(),
  notes: z.string().max(1000).nullable().optional(),
});

const inputSchema = z
  .object({
    name: z.string().min(1).max(160),
    // sku no se acepta del input: se auto-genera al crear (PTK-PROD-NNNNNN)
    // y es inmutable después.
    description: z.string().max(2000).nullable().optional(),
    // Notas internas (admin). Se aceptan del input pero el controller las
    // ignora si el usuario no es administrativo.
    notes: z.string().max(4000).nullable().optional(),
    imageUrl: z.string().url().nullable().optional(),
    isActive: z.boolean().optional(),
    marketingMonthly: z.number().nonnegative(),
    estimatedUnitsMonth: z.number().positive(),
    assemblyMinutes: z.number().nonnegative(),
    managementMinutes: z.number().nonnegative(),
    machineId: z.string().min(1).nullable(),
    // El markup viene 100% de la categoría: el campo es obligatorio.
    categoryId: z.string().min(1, 'Seleccioná una categoría para el producto'),
    pieces: z.array(pieceSchema).min(0),
    materials: z.array(materialLineSchema).min(0),
    channels: z.array(channelLineSchema).optional(),
  })
  // El producto debe tener al menos una pieza impresa o un insumo extra.
  // Sin ninguno de los dos no hay nada que costear.
  .refine((data) => data.pieces.length > 0 || data.materials.length > 0, {
    message: 'El producto debe tener al menos una pieza impresa o un insumo',
    path: ['pieces'],
  });

/** Reactivar (o archivar) un producto sin mandar su ficha entera (F26·5). */
const activeSchema = z.object({ isActive: z.boolean() }).strict();

const overridesSchema = z.object({
  filamentOverrides: z.record(z.string(), z.string()).optional(),
});

@UseGuards(PermissionsGuard)
@Controller('products')
export class ProductsController {
  constructor(
    private readonly products: ProductsService,
    private readonly costing: CostingService,
    private readonly pricing: PricingService,
  ) {}

  @Permissions('product:read')
  @Get()
  list() {
    return this.products.list();
  }

  @Permissions('product:read')
  @Get(':id')
  get(@Param('id') id: string, @CurrentUser() user: AccessPayload) {
    // Las notas internas solo se devuelven a usuarios administrativos.
    return this.products.get(id, user.permissions.includes(NOTES_PERMISSION));
  }

  // El costeo es todo costo: pide además "Ver costos y márgenes" (F25·7, D26).
  @Permissions('product:read', MARGINS_PERMISSION)
  @Get(':id/cost')
  cost(@Param('id') id: string) {
    return this.costing.forProduct(id);
  }

  @Permissions('product:read', MARGINS_PERMISSION)
  @Post(':id/cost')
  costWithOverrides(
    @Param('id') id: string,
    @Body(ZodValidation(overridesSchema)) body: z.infer<typeof overridesSchema>,
  ) {
    return this.costing.forProduct(id, body);
  }

  @Permissions('product:read')
  @Get(':id/prices')
  async prices(@Param('id') id: string, @CurrentUser() user: AccessPayload) {
    const all = await this.pricing.forProduct(id);
    // El costo, la ganancia y el markup salen solo con "Ver costos y márgenes"
    // (F25·7), y los del canal sin factura, con "Ver precios sin factura" (F25·3).
    const prices = user.permissions.includes(MARGINS_PERMISSION) ? all : pricesWithoutMargins(all);
    return user.permissions.includes(NO_INVOICE_PERMISSION)
      ? prices
      : withoutNoInvoicePrices(prices);
  }

  @Permissions('product:write')
  @Post()
  create(
    @Body(ZodValidation(inputSchema)) body: z.infer<typeof inputSchema>,
    @CurrentUser() user: AccessPayload,
  ) {
    const canNotes = user.permissions.includes(NOTES_PERMISSION);
    return this.products.create(
      { ...body, notes: canNotes ? (body.notes ?? null) : null },
      user.sub,
      canNotes,
    );
  }

  @Permissions('product:write')
  @AffectsPrices('Producto editado')
  @Put(':id')
  update(
    @Param('id') id: string,
    @Body(ZodValidation(inputSchema)) body: z.infer<typeof inputSchema>,
    @CurrentUser() user: AccessPayload,
  ) {
    const canNotes = user.permissions.includes(NOTES_PERMISSION);
    // No-admin: notes = undefined → el service preserva las existentes.
    // La respuesta también respeta la visibilidad de las notas.
    return this.products.update(
      id,
      { ...body, notes: canNotes ? (body.notes ?? null) : undefined },
      user.sub,
      canNotes,
    );
  }

  // Archivar un producto saca sus variantes de la tienda y reactivarlo las
  // devuelve: como al archivarlo, el recálculo avisa al sitio (`catalog.changed`).
  @Permissions('product:write')
  @AffectsPrices('Producto reactivado o archivado')
  @Patch(':id')
  setActive(
    @Param('id') id: string,
    @Body(ZodValidation(activeSchema)) body: z.infer<typeof activeSchema>,
    @CurrentUser() user: AccessPayload,
  ) {
    return this.products.setActive(
      id,
      body.isActive,
      user.sub,
      user.permissions.includes(NOTES_PERMISSION),
    );
  }

  @Permissions('product:write')
  @AffectsPrices('Producto archivado')
  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id') id: string, @CurrentUser() user: AccessPayload): Promise<void> {
    await this.products.remove(id, user.sub);
  }
}
