import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { CustomerType } from '@prisma/client';
import { emailSchema, fieldLabel, type RemovalResultDto } from '@tienda3d/shared';
import type { Response } from 'express';
import { z } from 'zod';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import {
  MARGINS_PERMISSION,
  MONTHLY_CLOSE_PERMISSION,
  NO_INVOICE_PERMISSION,
  Permissions,
  STORE_CATALOG_PERMISSION,
} from '@/common/decorators/permissions.decorator';
import { PermissionsGuard } from '@/common/guards/permissions.guard';
import { ZodValidation } from '@/common/pipes/zod-validation.pipe';
import type { AccessPayload } from '../auth/auth.service';
import { assertCanChangeMargins, pricesWithoutMargins } from '../pricing/margins';
import { withoutNoInvoicePrices } from '../pricing/no-invoice';
import { CustomerCatalogPdfService } from './customer-catalog-pdf.service';
import { CustomerCatalogService, withoutMargins } from './customer-catalog.service';
import { CustomerCronService } from './customer-cron.service';
import { CustomerPricingService } from './customer-pricing.service';
import {
  CustomersService,
  CustomersWriteService,
  customerWithoutMargins,
  type CustomerDetail,
} from './customers.service';
import { startOfBusinessMonth } from '@/common/utils/date';
import { queryBoolean } from '@/common/utils/query-boolean';

const listQuerySchema = z.object({
  activeOnly: queryBoolean.optional(),
  type: z.nativeEnum(CustomerType).optional(),
});

// Cada campo dice su nombre en el mensaje, en castellano (F27·21): el panel
// muestra solo el mensaje, sin decir de qué campo es.
const customerInputSchema = z.object({
  name: z.string(fieldLabel('el nombre')).min(1).max(160),
  type: z.nativeEnum(CustomerType, fieldLabel('el tipo')).optional(),
  email: emailSchema.nullable().optional(),
  phone: z.string(fieldLabel('el teléfono')).max(60).nullable().optional(),
  taxId: z.string(fieldLabel('el CUIT/CUIL')).max(40).nullable().optional(),
  notes: z.string(fieldLabel('las notas')).max(2000).nullable().optional(),
  isActive: z.boolean().optional(),
  skipChannelCommission: z.boolean().optional(),
  skipMarketing: z.boolean().optional(),
  skipRegime: z.boolean().optional(),
  skipReinvestment: z.boolean().optional(),
  hasPortalAccess: z.boolean().optional(),
});

const customerUpdateSchema = customerInputSchema.partial();

const commitmentInputSchema = z.object({
  categoryId: z.string().min(1),
  minTierQty: z.number().int().min(1).nullable().optional(),
  monthlyCommitmentQty: z.number().int().min(1).nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
});

const productOverrideSchema = z.object({
  productId: z.string().min(1),
  customMarkupPct: z.number().min(0).max(1000).nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
});

const suspensionInputSchema = z.object({
  suspend: z.boolean(),
});

/** Si quien pide puede ver los precios sin factura (F25·3, D27). */
const canNoInvoice = (user: AccessPayload) => user.permissions.includes(NO_INVOICE_PERMISSION);

/** Si quien pide puede ver el costo, la ganancia y el markup (F25·2, F25·7 y F25·8, D26). */
const canSeeMargins = (user: AccessPayload) => user.permissions.includes(MARGINS_PERMISSION);

/**
 * La ficha de un cliente, con sus notas (F27·5) y con el markup propio de sus
 * productos (cliente especial) solo para quien tiene "Ver costos y márgenes"
 * (F25·8).
 */
const forUser = (customer: CustomerDetail, user: AccessPayload) =>
  canSeeMargins(user) ? customer : customerWithoutMargins(customer);

/** Si quien pide puede abrir o cerrar el catálogo de un cliente en la tienda (F25·4, D28). */
const canStoreCatalog = (user: AccessPayload) =>
  user.permissions.includes(STORE_CATALOG_PERMISSION);

@UseGuards(PermissionsGuard)
@Controller('customers')
export class CustomersController {
  constructor(
    private readonly customers: CustomersService,
    private readonly write: CustomersWriteService,
    private readonly customerPricing: CustomerPricingService,
    private readonly cron: CustomerCronService,
    private readonly catalog: CustomerCatalogService,
    private readonly catalogPdf: CustomerCatalogPdfService,
  ) {}

  // ---------- Lectura ----------

  @Permissions('customer:read')
  @Get()
  list(@Query(ZodValidation(listQuerySchema)) query: z.infer<typeof listQuerySchema>) {
    return this.customers.list(query);
  }

  @Permissions('customer:read')
  @Get(':id')
  async get(@Param('id') id: string, @CurrentUser() user: AccessPayload) {
    return forUser(await this.customers.getDetail(id), user);
  }

  @Permissions('customer:read')
  @Get(':id/products/:productId/prices')
  async productPrices(
    @Param('id') id: string,
    @Param('productId') productId: string,
    @CurrentUser() user: AccessPayload,
  ) {
    const all = await this.customerPricing.forCustomerProduct(id, productId);
    // El costo, la ganancia y el markup salen solo con "Ver costos y márgenes"
    // (F25·7), y los del canal sin factura, con "Ver precios sin factura" (F25·3).
    const prices = canSeeMargins(user) ? all : pricesWithoutMargins(all);
    return canNoInvoice(user) ? prices : withoutNoInvoicePrices(prices);
  }

  @Permissions('customer:read')
  @Get(':id/quotes')
  quotes(@Param('id') id: string, @CurrentUser() user: AccessPayload) {
    return this.customers.listQuotes(id, canNoInvoice(user));
  }

  @Permissions('customer:read')
  @Get(':id/volumes')
  volumes(@Param('id') id: string) {
    return this.customers.listVolumes(id);
  }

  @Permissions('customer:read')
  @Get(':id/catalog')
  async catalogJson(@Param('id') id: string, @CurrentUser() user: AccessPayload) {
    const catalog = await this.catalog.forCustomer(id, { noInvoice: canNoInvoice(user) });
    // El markup y la ganancia salen solo con "Ver costos y márgenes" (F25·2).
    return canSeeMargins(user) ? catalog : withoutMargins(catalog);
  }

  @Permissions('customer:read')
  @Get(':id/catalog.pdf')
  async catalogPdfDownload(
    @Param('id') id: string,
    @Res() res: Response,
    @CurrentUser() user: AccessPayload,
    @Query('showMargins') showMarginsRaw?: string,
  ): Promise<void> {
    // ?showMargins=true → vista interna con columnas Markup% y Ganancia, que
    // pide "Ver costos y márgenes" (F25·2). Default false → versión cliente
    // (limpia, solo cantidad + precio).
    const showMargins = showMarginsRaw === 'true' || showMarginsRaw === '1';
    if (showMargins && !canSeeMargins(user)) {
      throw new ForbiddenException(`Permiso requerido: ${MARGINS_PERMISSION}`);
    }
    const data = await this.catalog.forCustomer(id, { noInvoice: canNoInvoice(user) });
    const buffer = await this.catalogPdf.render(data, { showMargins });
    const safeName = data.customerName.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
    const suffix = showMargins ? '-interno' : '';
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="catalogo-${safeName}${suffix}.pdf"`,
    );
    res.send(buffer);
  }

  /**
   * El cierre mensual a mano: el botón "Correr el cierre mensual" de Clientes.
   * El cron lo corre solo el día 1; esto sirve para correrlo si el cron falló.
   * Devuelve el resumen (evaluados, suspendidos y el detalle de cada uno).
   *
   * Acepta opcionalmente `?asOf=YYYY-MM-DD` para simular una fecha distinta.
   * Puede suspender el mayoreo de un cliente: pide "Correr el cierre mensual"
   * (F26·6, D33), que de entrada tiene solo el admin, y no `customer:write`.
   * Un mes cerrado no se vuelve a cerrar (F26·7, D49): la respuesta lo dice con
   * `alreadyClosed`. Las suspensiones quedan en la auditoría con quien lo corrió,
   * y no como las del cron, que van sin usuario (F26·9).
   */
  @Permissions(MONTHLY_CLOSE_PERMISSION)
  @Post('cron/monthly-close')
  runMonthlyClose(@CurrentUser() user: AccessPayload, @Query('asOf') asOf?: string) {
    const referenceDate = asOf ? new Date(asOf) : new Date();
    if (Number.isNaN(referenceDate.getTime())) {
      // Error pelado ⇒ el filtro global lo normalizaba a 500; es un 400.
      throw new BadRequestException('asOf debe ser una fecha válida (YYYY-MM-DD).');
    }
    // Con un asOf de un mes que no empezó se cerraría el mes en curso, y como un
    // mes cerrado no se vuelve a cerrar, el cierre de verdad no lo evaluaría.
    if (startOfBusinessMonth(referenceDate) > startOfBusinessMonth(new Date())) {
      throw new BadRequestException(
        'asOf no puede ser de un mes que todavía no empezó: cerraría un mes sin terminar.',
      );
    }
    return this.cron.runMonthlyClose(referenceDate, user.sub);
  }

  // ---------- Escritura: Customer ----------

  // Si el pedido cambia "Catálogo en la tienda", pide además
  // STORE_CATALOG_PERMISSION (F25·4): sin él, 403 y no se guarda nada.
  @Permissions('customer:write')
  @Post()
  async create(
    @Body(ZodValidation(customerInputSchema)) body: z.infer<typeof customerInputSchema>,
    @CurrentUser() user: AccessPayload,
  ) {
    const { id } = await this.write.create(body, canStoreCatalog(user), user.sub);
    return forUser(await this.customers.getDetail(id), user);
  }

  @Permissions('customer:write')
  @Patch(':id')
  async update(
    @Param('id') id: string,
    @Body(ZodValidation(customerUpdateSchema)) body: z.infer<typeof customerUpdateSchema>,
    @CurrentUser() user: AccessPayload,
  ) {
    await this.write.update(id, body, canStoreCatalog(user), user.sub);
    return forUser(await this.customers.getDetail(id), user);
  }

  // 200 con lo que pasó: con cotizaciones o pedidos de la tienda queda inactivo (F27·4, D48).
  @Permissions('customer:write')
  @Delete(':id')
  remove(@Param('id') id: string, @CurrentUser() user: AccessPayload): Promise<RemovalResultDto> {
    return this.write.remove(id, user.sub);
  }

  // ---------- Escritura: commitments ----------

  @Permissions('customer:write')
  @Post(':id/commitments')
  async upsertCommitment(
    @Param('id') id: string,
    @Body(ZodValidation(commitmentInputSchema)) body: z.infer<typeof commitmentInputSchema>,
    @CurrentUser() user: AccessPayload,
  ) {
    await this.write.upsertCommitment(id, body, user.sub);
    return forUser(await this.customers.getDetail(id), user);
  }

  @Permissions('customer:write')
  @Delete(':id/commitments/:commitmentId')
  @HttpCode(204)
  async removeCommitment(
    @Param('id') id: string,
    @Param('commitmentId') commitmentId: string,
    @CurrentUser() user: AccessPayload,
  ): Promise<void> {
    await this.write.removeCommitment(id, commitmentId, user.sub);
  }

  @Permissions('customer:write')
  @Patch(':id/commitments/:commitmentId/suspension')
  async toggleSuspension(
    @Param('id') id: string,
    @Param('commitmentId') commitmentId: string,
    @Body(ZodValidation(suspensionInputSchema)) body: z.infer<typeof suspensionInputSchema>,
    @CurrentUser() user: AccessPayload,
  ) {
    await this.write.toggleSuspension(id, commitmentId, body.suspend, user.sub);
    return forUser(await this.customers.getDetail(id), user);
  }

  // ---------- Escritura: productos asignados (SPECIAL) ----------

  // Asignar un producto sigue pidiendo `customer:write`; fijarle el markup
  // propio pide además "Ver costos y márgenes" (F25·8): sin él, 403 y no se
  // guarda nada.
  @Permissions('customer:write')
  @Post(':id/products')
  async upsertProduct(
    @Param('id') id: string,
    @Body(ZodValidation(productOverrideSchema)) body: z.infer<typeof productOverrideSchema>,
    @CurrentUser() user: AccessPayload,
  ) {
    assertCanChangeMargins(body, ['customMarkupPct'], canSeeMargins(user));
    await this.write.upsertProduct(id, body, user.sub);
    return forUser(await this.customers.getDetail(id), user);
  }

  @Permissions('customer:write')
  @Delete(':id/products/:productId')
  @HttpCode(204)
  async removeProduct(
    @Param('id') id: string,
    @Param('productId') productId: string,
    @CurrentUser() user: AccessPayload,
  ): Promise<void> {
    await this.write.removeProduct(id, productId, user.sub);
  }
}
