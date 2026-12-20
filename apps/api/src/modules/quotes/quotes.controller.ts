import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { QuoteStatus, QuoteType } from '@prisma/client';
import type { Response } from 'express';
import { z } from 'zod';
import {
  adhocCostSchema,
  keychainMatrixSchema,
  quoteCreateSchema as createSchema,
  quoteListQuerySchema as listQuerySchema,
  quotePreviewSchema as previewSchema,
  quoteStatusUpdateSchema as statusSchema,
  type QuoteStatusValue,
  type QuoteTypeValue,
} from '@tienda3d/shared';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import {
  MARGINS_PERMISSION,
  NO_INVOICE_PERMISSION,
  Permissions,
} from '@/common/decorators/permissions.decorator';
import { PermissionsGuard } from '@/common/guards/permissions.guard';
import { ZodValidation } from '@/common/pipes/zod-validation.pipe';
import type { AccessPayload } from '../auth/auth.service';
import { CostingService } from '../costing/costing.service';
import { PdfService } from './pdf.service';
import {
  keychainMatrixWithoutMargins,
  previewWithoutMargins,
  quoteWithoutMargins,
} from './quote-margins';
import { QuotesService } from './quotes.service';

/**
 * Los schemas de request viven en `@tienda3d/shared` para que la API y los
 * formularios de web validen el MISMO contrato. Antes estaban acá y web
 * re-declaraba a mano la forma de cada payload: agregar un campo no producía
 * ningún error del otro lado.
 */

/**
 * Verificación en tiempo de compilación: los literales del schema compartido
 * tienen que cubrir exactamente los enums de Prisma. `shared` no puede importar
 * `@prisma/client` (lo consume también el bundle del navegador), así que ésta
 * es la costura donde se comprueba que no se separaron. Si alguien agrega un
 * QuoteStatus en el schema y no en shared —o al revés— esto no compila.
 */
type AssertEqual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
const _statusMatchesPrisma: AssertEqual<QuoteStatusValue, QuoteStatus> = true;
const _typeMatchesPrisma: AssertEqual<QuoteTypeValue, QuoteType> = true;
void _statusMatchesPrisma;
void _typeMatchesPrisma;

/** Si quien pide puede cotizar sin factura y ver esos precios (F25·3, D27). */
const canNoInvoice = (user: AccessPayload) => user.permissions.includes(NO_INVOICE_PERMISSION);

/**
 * Si quien pide puede ver el costo, la ganancia y el markup (F25·7, D26): sin
 * "Ver costos y márgenes", las cotizaciones y sus vistas previas llegan solo
 * con los precios.
 */
const canSeeMargins = (user: AccessPayload) => user.permissions.includes(MARGINS_PERMISSION);

@UseGuards(PermissionsGuard)
@Controller('quotes')
export class QuotesController {
  constructor(
    private readonly quotes: QuotesService,
    private readonly pdf: PdfService,
    private readonly costing: CostingService,
  ) {}

  @Permissions('quote:read')
  @Get()
  list(
    @Query(ZodValidation(listQuerySchema)) query: z.infer<typeof listQuerySchema>,
    @CurrentUser() user: AccessPayload,
  ) {
    return this.quotes.list(query, canNoInvoice(user));
  }

  /** Para el contador del menú: pedidos de la tienda sin responder (F21·3). */
  @Permissions('quote:read')
  @Get('store-pending/count')
  async storePending() {
    return { count: await this.quotes.storePendingCount() };
  }

  @Permissions('quote:read')
  @Get(':id')
  async get(@Param('id') id: string, @CurrentUser() user: AccessPayload) {
    await this.quotes.assertVisible(id, canNoInvoice(user));
    // El desglose del cálculo (F25·2), el costo, la ganancia y el markup de
    // cada renglón (F25·7) salen solo con "Ver costos y márgenes".
    const margins = canSeeMargins(user);
    const quote = await this.quotes.get(id, margins);
    return margins ? quote : quoteWithoutMargins(quote);
  }

  @Permissions('quote:create')
  @Post()
  async create(
    @Body(ZodValidation(createSchema)) body: z.infer<typeof createSchema>,
    @CurrentUser() user: AccessPayload,
  ) {
    await this.quotes.assertCanQuoteWith(body.channelId, canNoInvoice(user));
    // customerName puede venir vacío si vino customerId; el service completa
    // del Customer. Si no hay ninguno de los dos, falla en el service.
    const quote = await this.quotes.create(
      { ...body, customerName: body.customerName ?? '' },
      user.sub,
    );
    return canSeeMargins(user) ? quote : quoteWithoutMargins(quote);
  }

  @Permissions('quote:create')
  @Post('preview-item')
  async preview(
    @Body(ZodValidation(previewSchema)) body: z.infer<typeof previewSchema>,
    @CurrentUser() user: AccessPayload,
  ) {
    await this.quotes.assertCanQuoteWith(body.channelId, canNoInvoice(user));
    const preview = await this.quotes.previewItem(
      body.item,
      body.channelId,
      body.customerId ?? null,
    );
    return canSeeMargins(user) ? preview : previewWithoutMargins(preview);
  }

  /** El costeo de una pieza a medida: todo es costo, así que pide el permiso (F25·7). */
  @Permissions('quote:create', MARGINS_PERMISSION)
  @Post('adhoc-cost')
  adhocCost(@Body(ZodValidation(adhocCostSchema)) body: z.infer<typeof adhocCostSchema>) {
    return this.costing.forAdhoc(body.payload);
  }

  /**
   * Devuelve el precio unitario y total para cada tier de llaveros, con el
   * mismo payload (materiales/minutos). Se usa para la tabla comparativa de
   * `/cotizaciones/nueva-llaveros`: el vendedor ve el incentivo de saltar de
   * tier sin tener que cambiar la cantidad y recalcular una por una.
   */
  @Permissions('quote:create')
  @Post('keychain-matrix')
  async keychainMatrix(
    @Body(ZodValidation(keychainMatrixSchema)) body: z.infer<typeof keychainMatrixSchema>,
    @CurrentUser() user: AccessPayload,
  ) {
    await this.quotes.assertCanQuoteWith(body.channelId, canNoInvoice(user));
    const matrix = await this.quotes.keychainMatrix(body);
    // El markup de cada escala sale solo con "Ver costos y márgenes" (F25·7).
    return canSeeMargins(user) ? matrix : keychainMatrixWithoutMargins(matrix);
  }

  // Cambiar el estado NO es una lectura: pasar a ACCEPTED dispara la imputación
  // de volúmenes mensuales, que alimenta las suspensiones automáticas del cierre
  // de mes. Con `quote:read` el rol viewer podía cerrar ventas.
  @Permissions('quote:create')
  @Patch(':id/status')
  async setStatus(
    @Param('id') id: string,
    @Body(ZodValidation(statusSchema)) body: z.infer<typeof statusSchema>,
    @CurrentUser() user: AccessPayload,
  ) {
    await this.quotes.assertVisible(id, canNoInvoice(user));
    const quote = await this.quotes.setStatus(id, body.status, user.sub, body.rejectionNote);
    return canSeeMargins(user) ? quote : quoteWithoutMargins(quote);
  }

  @Permissions('quote:create')
  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id') id: string, @CurrentUser() user: AccessPayload): Promise<void> {
    await this.quotes.assertVisible(id, canNoInvoice(user));
    await this.quotes.remove(id, user.sub);
  }

  @Permissions('quote:export')
  @Get(':id/pdf')
  async downloadPdf(
    @Param('id') id: string,
    @Res() res: Response,
    @CurrentUser() user: AccessPayload,
  ): Promise<void> {
    await this.quotes.assertVisible(id, canNoInvoice(user));
    const quote = await this.quotes.get(id);
    const buffer = await this.pdf.generateQuotePdf(quote);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${quote.code}.pdf"`);
    res.send(buffer);
  }
}
