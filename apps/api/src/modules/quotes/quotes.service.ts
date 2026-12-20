import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, QuoteStatus, QuoteType } from '@prisma/client';
import { NO_INVOICE_PERMISSION } from '@/common/decorators/permissions.decorator';
import { AuditService } from '@/modules/audit/audit.service';
import { OutboxService } from '@/modules/outbox/outbox.service';
import { WebQuoteRequestsService } from '@/modules/web-quote-requests/web-quote-requests.service';
import { PrismaService } from '@/common/prisma/prisma.service';
import { dec } from '@/common/utils/decimal';
import { formatDateAr, startOfBusinessMonth } from '@/common/utils/date';
import { DocumentCodeService } from '@/common/utils/document-code';
import { CostingService } from '../costing/costing.service';
import type { CostingResult } from '../costing/costing.types';
import {
  CustomersService,
  hasWholesaleTerms,
  type CustomerWithRelations,
} from '../customers/customers.service';
import {
  KeychainScaleTiersService,
  type KeychainScaleTierDto,
} from '../keychain-scale-tiers/keychain-scale-tiers.service';
import { keychainLotTotal, splitKeychainLot } from '../keychain-scale-tiers/keychain-lot';
import { PricingEngine } from '../pricing/pricing.engine';
import { NO_INVOICE_CHANNEL_KIND, visibleQuotes } from '../pricing/no-invoice';
import { PricingService } from '../pricing/pricing.service';
import { roundPriceUp } from '../pricing/round-price';
import type { CustomerPricingProfile, PriceLine, PricingGlobals } from '../pricing/pricing.types';
import { CategoryTiersService } from '../categories/category-tiers.service';
import { isValidityOver, quoteValidUntil } from './quote-validity';
import type {
  AdhocItemInput,
  AdhocItemPayload,
  QuoteCreateInput,
  QuoteDto,
  QuoteItemDto,
  QuoteItemInput,
  QuoteItemKeychainLot,
  QuoteItemPreviewDto,
  QuoteItemPricingBreakdown,
  QuoteSummaryDto,
} from './quotes.types';

type CustomerSnapshot = CustomerWithRelations & { capturedAt: string };

/**
 * Lecturas que NO dependen del ítem (parámetros globales, grilla de escalas de
 * llavero) memoizadas por invocación pública.
 *
 * `buildItemRow` corre una vez por ítem, y cada corrida releía lo mismo: los
 * globals de pricing, la grilla de escalas, el tamaño de tanda y la hora de
 * diseño. Una cotización de 10 ítems hacía 10 veces cada una de esas queries.
 * La caché vive lo que dura la request, así que no hay riesgo de servir un
 * parámetro viejo entre requests.
 */
class QuoteBuildCache {
  private globals?: Promise<PricingGlobals>;
  private scaleTiers?: Promise<KeychainScaleTierDto[]>;
  private batchSize?: Promise<number>;
  private designHourCost?: Promise<number>;

  constructor(
    private readonly loaders: {
      globals: () => Promise<PricingGlobals>;
      scaleTiers: () => Promise<KeychainScaleTierDto[]>;
      batchSize: () => Promise<number>;
      designHourCost: () => Promise<number>;
    },
  ) {}

  getGlobals(): Promise<PricingGlobals> {
    return (this.globals ??= this.loaders.globals());
  }
  getScaleTiers(): Promise<KeychainScaleTierDto[]> {
    return (this.scaleTiers ??= this.loaders.scaleTiers());
  }
  getBatchSize(): Promise<number> {
    return (this.batchSize ??= this.loaders.batchSize());
  }
  getDesignHourCost(): Promise<number> {
    return (this.designHourCost ??= this.loaders.designHourCost());
  }
}

/**
 * Resultado de `buildItemRow`: la fila a persistir más las piezas del cálculo
 * que la produjeron, para que el preview pueda mostrar advertencias sin
 * recalcular nada.
 */
type BuiltItemRow = {
  row: Prisma.QuoteItemUncheckedCreateWithoutQuoteInput;
  cost: CostingResult;
  line: PriceLine | null;
  /** Llavero personalizado (F24·1): cómo se armó el renglón. */
  keychain?: QuoteItemKeychainLot;
};

/** Flags del cliente que mueven el motor en una cotización a medida (sin producto). */
function adhocProfile(customerCtx: ResolvedCustomerContext | null): CustomerPricingProfile | null {
  return customerCtx
    ? {
        skipChannelCommission: customerCtx.customer.skipChannelCommission,
        skipMarketing: customerCtx.customer.skipMarketing,
        skipRegime: customerCtx.customer.skipRegime,
        skipReinvestment: customerCtx.customer.skipReinvestment,
      }
    : null;
}

/** Centavos: el precio promedio de un lote de llaveros no siempre es redondo. */
const cents = (value: number) => Math.round(value * 100) / 100;

type ResolvedCustomerContext = {
  customer: CustomerWithRelations;
  /** Snapshot serializable que se persiste en `Quote.customerProfileSnapshot`. */
  snapshot: CustomerSnapshot;
};

/** Lo que lee un cambio de estado: la imputación del volumen y los precios del día. */
const STATUS_CHANGE_INCLUDE = {
  items: {
    select: {
      id: true,
      productId: true,
      description: true,
      quantity: true,
      adhocPayload: true,
      product: {
        select: { categoryId: true, category: { select: { parentId: true } } },
      },
    },
  },
} satisfies Prisma.QuoteInclude;

type StatusChangeRow = Prisma.QuoteGetPayload<{ include: typeof STATUS_CHANGE_INCLUDE }>;

/** Una cotización recalculada con los precios del día, lista para guardar (F27·7). */
type RepricedQuote = {
  subtotal: number;
  total: number;
  validUntil: Date;
  customerProfileSnapshot: Prisma.InputJsonValue | null;
  items: Array<{ id: string; data: Prisma.QuoteItemUpdateInput }>;
};

/** El renglón guardado como entrada del motor, para recalcularlo (F27·7). */
function toItemInput(item: StatusChangeRow['items'][number]): QuoteItemInput {
  const quantity = dec(item.quantity);
  if (item.productId) {
    return { type: 'PRODUCT', productId: item.productId, quantity, description: item.description };
  }
  if (item.adhocPayload && typeof item.adhocPayload === 'object') {
    return {
      type: 'ADHOC',
      description: item.description,
      quantity,
      payload: item.adhocPayload as unknown as AdhocItemPayload,
    };
  }
  throw new BadRequestException(`El producto de "${item.description}" ya no existe`);
}

@Injectable()
export class QuotesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly costing: CostingService,
    private readonly pricing: PricingService,
    private readonly engine: PricingEngine,
    private readonly categoryTiers: CategoryTiersService,
    private readonly audit: AuditService,
    private readonly customers: CustomersService,
    private readonly keychainScaleTiers: KeychainScaleTiersService,
    private readonly codes: DocumentCodeService,
    private readonly webQuoteRequests: WebQuoteRequestsService,
    private readonly outbox: OutboxService,
  ) {}

  /**
   * `noInvoice`: si quien pide tiene "Ver precios sin factura" (F25·3); sin él,
   * las cotizaciones del canal sin factura no aparecen.
   */
  async list(
    filters: { type?: QuoteType; templateKind?: 'KEYCHAIN'; source?: 'store' },
    noInvoice: boolean,
  ): Promise<QuoteSummaryDto[]> {
    // Filtro por templateKind: como vive dentro del JSON `adhocPayload`,
    // usamos Prisma JSON path. Si pidieron keychain, forzamos type=ADHOC
    // y buscamos items con `templateKind: 'KEYCHAIN'` en el payload.
    const where: Prisma.QuoteWhereInput = {};
    if (filters.type) where.type = filters.type;
    if (filters.source === 'store') where.externalId = { not: null };
    if (filters.templateKind === 'KEYCHAIN') {
      where.type = QuoteType.ADHOC;
      where.items = {
        some: {
          adhocPayload: {
            path: ['templateKind'],
            equals: 'KEYCHAIN',
          },
        },
      };
    }

    const quotes = await this.prisma.quote.findMany({
      where: { AND: [where, visibleQuotes(noInvoice)] },
      orderBy: { createdAt: 'desc' },
      include: {
        // Necesitamos `adhocPayload` para derivar `templateKind` en el DTO.
        items: { select: { id: true, adhocPayload: true } },
        channel: { select: { name: true } },
      },
    });
    return quotes.map((q) => ({
      id: q.id,
      code: q.code,
      type: q.type,
      status: q.status,
      customerName: q.customerName,
      channelName: q.channel?.name ?? null,
      total: dec(q.total),
      itemCount: q.items.length,
      fromStore: q.externalId !== null,
      createdAt: q.createdAt,
      templateKind: q.items.some(
        (i) =>
          i.adhocPayload &&
          typeof i.adhocPayload === 'object' &&
          !Array.isArray(i.adhocPayload) &&
          (i.adhocPayload as { templateKind?: unknown }).templateKind === 'KEYCHAIN',
      )
        ? 'KEYCHAIN'
        : null,
    }));
  }

  async get(id: string, includeBreakdown = false): Promise<QuoteDto> {
    const q = await this.prisma.quote.findUnique({
      where: { id },
      include: {
        items: true,
        channel: { select: { name: true } },
        webQuoteRequest: { select: { id: true } },
      },
    });
    if (!q) throw new NotFoundException('Cotización inexistente');
    return this.withColors(this.toDto(q, includeBreakdown), q.items);
  }

  /**
   * Cotizar con el canal sin factura (Efectivo) pide "Ver precios sin factura"
   * (F25·3, D27): sin él, 403 al crear, al previsualizar y en la tabla de
   * llaveros. Un canal que no existe sigue su camino y da el 404 de siempre.
   */
  async assertCanQuoteWith(channelId: string | null | undefined, noInvoice: boolean) {
    if (noInvoice || !channelId) return;
    const channel = await this.prisma.channel.findUnique({
      where: { id: channelId },
      select: { kind: true },
    });
    if (channel?.kind === NO_INVOICE_CHANNEL_KIND) {
      throw new ForbiddenException(`Permiso requerido: ${NO_INVOICE_PERMISSION}`);
    }
  }

  /**
   * Una cotización del canal sin factura no existe para quien no tiene el
   * permiso (F25·3): 403 al abrirla, bajar su PDF, cambiarle el estado o
   * borrarla. Si no existe, el 404 lo da el método que sigue.
   */
  async assertVisible(id: string, noInvoice: boolean) {
    if (noInvoice) return;
    const quote = await this.prisma.quote.findUnique({
      where: { id },
      select: { channel: { select: { kind: true } } },
    });
    if (quote?.channel?.kind === NO_INVOICE_CHANNEL_KIND) {
      throw new ForbiddenException(`Permiso requerido: ${NO_INVOICE_PERMISSION}`);
    }
  }

  /** Para el contador del menú: pedidos de la tienda que esperan respuesta (F21·3). */
  async storePendingCount(): Promise<number> {
    return this.prisma.quote.count({
      where: { externalId: { not: null }, status: QuoteStatus.SENT },
    });
  }

  /** Los colores elegidos en un pedido de la tienda, con sus nombres (F21·3). */
  private async withColors(
    dto: QuoteDto,
    items: Array<{ id: string; filamentOverrides: Prisma.JsonValue }>,
  ): Promise<QuoteDto> {
    const chosen = new Map(
      items.flatMap((i) =>
        i.filamentOverrides && typeof i.filamentOverrides === 'object'
          ? [[i.id, i.filamentOverrides as Record<string, string>]]
          : [],
      ),
    );
    if (chosen.size === 0) return dto;
    const overrides = [...chosen.values()];
    const [pieces, materials] = await Promise.all([
      this.prisma.productPiece.findMany({
        where: { id: { in: overrides.flatMap((o) => Object.keys(o)) } },
        select: { id: true, name: true },
      }),
      this.prisma.material.findMany({
        where: { id: { in: overrides.flatMap((o) => Object.values(o)) } },
        select: { id: true, name: true, color: true, colorHex: true },
      }),
    ]);
    const pieceName = new Map(pieces.map((p) => [p.id, p.name]));
    const material = new Map(materials.map((m) => [m.id, m]));
    return {
      ...dto,
      items: dto.items.map((item) => ({
        ...item,
        colors: Object.entries(chosen.get(item.id) ?? {}).map(([pieceId, materialId]) => ({
          pieceName: pieceName.get(pieceId) ?? 'Pieza',
          colorName: material.get(materialId)?.color ?? material.get(materialId)?.name ?? '—',
          colorHex: material.get(materialId)?.colorHex ?? null,
        })),
      })),
    };
  }

  async create(input: QuoteCreateInput, actorId: string | null): Promise<QuoteDto> {
    if (input.items.length === 0) {
      throw new BadRequestException('La cotización debe tener al menos un ítem');
    }

    // Enforce homogeneous quote: either all PRODUCT or all ADHOC items.
    const itemTypes = new Set(input.items.map((i) => i.type));
    if (itemTypes.size > 1) {
      throw new BadRequestException(
        'Una cotización debe contener solo productos del catálogo o solo piezas instantáneas, no mezclados',
      );
    }
    const quoteType: QuoteType =
      input.items[0]?.type === 'ADHOC' ? QuoteType.ADHOC : QuoteType.PRODUCT;

    // Si vino customerId: cargamos el cliente, validamos catálogo y
    // autocompletamos los datos textuales si el caller no los pasó.
    const customerCtx = input.customerId
      ? await this.resolveCustomerContext(input.customerId, input.items)
      : null;

    // Fase 5/6 reemplazarán este fallback por el del checkbox "sin factura":
    // por ahora el caller (form web) sigue mandando channelId. Si no manda,
    // queda null y el motor usa cost = price (caso "sin canal").
    const channelId = input.channelId ?? null;

    // De una solicitud de personalización (F15·3): se valida antes de tomar el código.
    if (input.webQuoteRequestId)
      await this.webQuoteRequests.assertQuotable(input.webQuoteRequestId);

    const code = await this.nextCode(quoteType);
    // Una sola caché para toda la cotización: los parámetros globales y la
    // grilla de escalas se leen una vez, no una vez por ítem.
    const cache = this.newBuildCache();
    const built = await Promise.all(
      input.items.map((item) => this.buildItemRow(item, channelId, customerCtx, cache)),
    );
    const itemsData = built.map((b, i) => {
      const item = input.items[i]!;
      return item.type === 'PRODUCT' && item.filamentOverrides
        ? { ...b.row, filamentOverrides: item.filamentOverrides }
        : b.row;
    });
    // Cada lineTotal ya es múltiplo del paso (unitPrice y designSurcharge vienen
    // redondeados del motor), así que el subtotal también lo es. El descuento
    // puede romper el múltiplo, por eso el total se redondea hacia arriba tras
    // restarlo. loadGlobals trae el paso (0 = sin redondeo).
    const { roundingStep } = await cache.getGlobals();
    const subtotal = itemsData.reduce((acc, i) => acc + Number(i.lineTotal), 0);
    const discount = input.discount ?? 0;
    const total = roundPriceUp(Math.max(subtotal - discount, 0), roundingStep);

    // Datos textuales del cliente: si vino customerId, los usamos como fuente
    // de verdad pero el caller puede pisarlos (ej. cliente paga a nombre de
    // un familiar para esta cotización).
    const customerName = input.customerName?.trim() || customerCtx?.customer.name || '';
    if (!customerName) {
      throw new BadRequestException('La cotización requiere un nombre de cliente');
    }
    const customerEmail = input.customerEmail ?? customerCtx?.customer.email ?? null;
    const customerPhone = input.customerPhone ?? customerCtx?.customer.phone ?? null;

    const created = await this.prisma.$transaction(async (tx) => {
      const quote = await tx.quote.create({
        data: {
          code,
          type: quoteType,
          // Un pedido de la tienda nace enviado: el equipo lo acepta o lo rechaza (F21·3).
          status: input.externalId ? QuoteStatus.SENT : QuoteStatus.DRAFT,
          externalId: input.externalId ?? null,
          customerName,
          customerEmail,
          customerPhone,
          customerNotes: input.customerNotes ?? null,
          customerId: input.customerId ?? null,
          customerProfileSnapshot: customerCtx
            ? (customerCtx.snapshot as unknown as Prisma.InputJsonValue)
            : Prisma.JsonNull,
          channelId,
          withInvoice: input.withInvoice ?? false,
          // Validez del documento: 15 días hábiles (lun-vie) desde la emisión.
          // Es una regla fija del negocio — si el caller manda validUntil se
          // respeta, si no se computa el default.
          validUntil: input.validUntil ? new Date(input.validUntil) : quoteValidUntil(new Date()),
          notes: input.notes ?? null,
          subtotal,
          discount,
          total,
          createdById: actorId,
          items: { create: itemsData },
        },
        include: { items: true, channel: { select: { name: true } } },
      });
      if (input.webQuoteRequestId) {
        await this.webQuoteRequests.linkQuote(tx, input.webQuoteRequestId, quote.id);
      }
      // Un pedido de la tienda (F21·4): el sitio guarda el código y avisa a la tienda.
      if (input.externalId) {
        await this.outbox.enqueue(tx, 'b2b_order.received', {
          externalId: input.externalId,
          quoteId: quote.id,
          code: quote.code,
          totalCents: Math.round(total * 100),
        });
      }
      return quote;
    });
    if (input.webQuoteRequestId) {
      await this.audit.record({
        actorId,
        entity: 'WebQuoteRequest',
        entityId: input.webQuoteRequestId,
        action: 'quoted',
        after: { quoteId: created.id, code: created.code },
      });
    }
    // La solicitud se vincula después de crear la cotización: el include no la ve.
    return { ...this.toDto(created), webQuoteRequestId: input.webQuoteRequestId ?? null };
  }

  /**
   * Carga el cliente + valida que pueda comprar todos los ítems PRODUCT.
   * Construye un snapshot del profile para persistir junto con la cotización.
   */
  private async resolveCustomerContext(
    customerId: string,
    items: QuoteItemInput[],
  ): Promise<ResolvedCustomerContext> {
    const customer = await this.customers.getWithRelations(customerId);
    if (!customer.isActive) {
      throw new BadRequestException('El cliente está desactivado');
    }
    // Validar que todos los productos del catálogo estén permitidos para
    // este cliente. ADHOC se permite siempre (el cliente puede pedir piezas
    // instantáneas sin restricción de categoría).
    const productItems = items.filter(
      (i): i is { type: 'PRODUCT'; productId: string; quantity: number; description?: string } =>
        i.type === 'PRODUCT',
    );
    // El cliente ya está cargado: se le pasa a canBuy para que no lo relea por
    // ítem. Antes una cotización de 10 ítems disparaba 10 getWithRelations
    // completos acá, más otros 10 en resolveProductProfile.
    const checks = await Promise.all(
      productItems.map(async (item) => ({
        productId: item.productId,
        ok: await this.customers.canBuy(customerId, item.productId, customer),
      })),
    );
    const denied = checks.find((c) => !c.ok);
    if (denied) {
      throw new ForbiddenException(
        `El cliente no tiene acceso al producto ${denied.productId} (catálogo restringido).`,
      );
    }
    return {
      customer,
      snapshot: { ...customer, capturedAt: new Date().toISOString() },
    };
  }

  /**
   * `rejectionNote` es el motivo de un rechazo (F28·10, D42): queda con la
   * cotización mientras siga rechazada y, si vino de la tienda, viaja en el aviso.
   *
   * La validez manda (F27·7, D40): con la validez cumplida una cotización no se
   * acepta, y enviarla así la recalcula con los precios del día. Aceptar pasa
   * siempre por acá: también los pedidos de la tienda, que se aceptan en el panel.
   */
  async setStatus(
    id: string,
    status: QuoteStatus,
    actorId: string,
    rejectionNote?: string,
  ): Promise<QuoteDto> {
    const note = rejectionNote?.trim() || null;
    if (note && status !== QuoteStatus.REJECTED) {
      throw new BadRequestException('El motivo va solo al rechazar la cotización.');
    }
    const existing = await this.findForStatusChange(id);
    if (!existing) throw new NotFoundException('Cotización inexistente');
    if (!this.isValidTransition(existing.status, status)) {
      throw new BadRequestException(`Transición no válida ${existing.status} → ${status}`);
    }
    const now = new Date();
    const validityOver = isValidityOver(existing.validUntil, now);
    if (status === QuoteStatus.ACCEPTED && validityOver) {
      throw new BadRequestException(
        `La validez de esta cotización terminó el ${formatDateAr(existing.validUntil!)}: ya no se puede aceptar. ` +
          'Volvela a borrador y enviala de nuevo, así sale con los precios de hoy.',
      );
    }
    const repriced =
      status === QuoteStatus.SENT && validityOver ? await this.reprice(existing, now) : null;
    await this.changeStatus(existing, status, { actorId, note, repriced });
    return this.get(id);
  }

  /**
   * El vencimiento diario (F27·7, D40): pasa a "Vencida" una enviada con la
   * validez cumplida por el mismo camino que vencerla a mano, así que si vino de
   * la tienda le avisa. False si ya no corresponde: otro la movió o la reenvió.
   */
  async expireIfDue(id: string, now: Date): Promise<boolean> {
    const existing = await this.findForStatusChange(id);
    if (existing?.status !== QuoteStatus.SENT || !isValidityOver(existing.validUntil, now)) {
      return false;
    }
    try {
      await this.changeStatus(existing, QuoteStatus.EXPIRED, {
        actorId: null,
        auditAction: 'auto-expire',
      });
      return true;
    } catch (error) {
      if (error instanceof ConflictException) return false;
      throw error;
    }
  }

  private findForStatusChange(id: string): Promise<StatusChangeRow | null> {
    return this.prisma.quote.findUnique({ where: { id }, include: STATUS_CHANGE_INCLUDE });
  }

  /**
   * El cambio de estado, en una transacción con el aviso a la tienda, la
   * imputación del volumen mensual y, si se reenvía vencida, los precios del día;
   * después, la auditoría. Lo usan el panel y el vencimiento diario.
   */
  private async changeStatus(
    existing: StatusChangeRow,
    status: QuoteStatus,
    opts: {
      actorId: string | null;
      note?: string | null;
      repriced?: RepricedQuote | null;
      auditAction?: string;
    },
  ): Promise<void> {
    const { actorId, note = null, repriced = null, auditAction = 'status-change' } = opts;
    const id = existing.id;
    const wasAccepted = existing.status === QuoteStatus.ACCEPTED;
    const willBeAccepted = status === QuoteStatus.ACCEPTED;
    const total = repriced ? repriced.total : dec(existing.total);

    await this.prisma.$transaction(async (tx) => {
      // Update condicional sobre el estado leído: la validación de transición
      // lee antes de escribir, así que sin esto dos requests concurrentes
      // pasarían ambos y la imputación de volumen —que es acumulativa— se
      // aplicaría dos veces. Si otro request ya movió la cotización, afecta 0
      // filas y abortamos. La validez también cuenta: así el vencimiento diario
      // no vence una que se reenvió mientras tanto con validez nueva (F27·7).
      const claimed = await tx.quote.updateMany({
        where: { id, status: existing.status, validUntil: existing.validUntil },
        // Salir del rechazo borra el motivo: el que vale es el del último rechazo.
        data: {
          status,
          rejectionNote: note,
          ...(repriced && {
            subtotal: repriced.subtotal,
            total: repriced.total,
            validUntil: repriced.validUntil,
            ...(repriced.customerProfileSnapshot && {
              customerProfileSnapshot: repriced.customerProfileSnapshot,
            }),
          }),
        },
      });
      if (claimed.count === 0) {
        throw new ConflictException(
          'La cotización cambió de estado mientras se procesaba. Recargá la página.',
        );
      }
      for (const item of repriced?.items ?? []) {
        await tx.quoteItem.update({ where: { id: item.id }, data: item.data });
      }

      // Un pedido de la tienda (F21·3): el cliente lo ve en Mi cuenta y, si es la
      // respuesta, le llega un mail. Volver a borrador o reenviarlo también se avisa
      // (F28·7): la tienda lo muestra "En revisión del taller", sin mail. Un rechazo
      // lleva su motivo, si lo tiene (F28·10). Reenviado vencido, va el total nuevo.
      if (existing.externalId) {
        await this.outbox.enqueue(tx, 'b2b_order.status_changed', {
          externalId: existing.externalId,
          code: existing.code,
          status,
          totalCents: Math.round(total * 100),
          rejectionNote: note,
          changedAt: new Date().toISOString(),
        });
      }

      // De una solicitud de personalización (F28·5, D37): enviarla la deja "Cotizada"
      // y la tienda se la manda al cliente; los cambios que siguen, también le llegan.
      // Reenviada vencida (F27·7), va con el total y la validez nuevos.
      await this.webQuoteRequests.quoteStatusChanged(tx, id, {
        code: existing.code,
        status,
        total: repriced ? new Prisma.Decimal(repriced.total) : existing.total,
        validUntil: repriced ? repriced.validUntil : existing.validUntil,
      });

      // Tracking del volumen mensual: solo importa cuando hay customerId.
      // Pasamos a ACCEPTED → incrementamos. Salimos de ACCEPTED → decrementamos.
      if (existing.customerId && wasAccepted !== willBeAccepted) {
        const sign = willBeAccepted ? 1 : -1;
        await this.applyMonthlyVolumeDelta(
          tx,
          existing.customerId,
          existing.items,
          existing.createdAt,
          sign,
        );
      }
    });

    await this.audit.record({
      actorId,
      entity: 'Quote',
      entityId: id,
      action: auditAction,
      before: repriced
        ? {
            status: existing.status,
            total: dec(existing.total),
            validUntil: existing.validUntil?.toISOString() ?? null,
          }
        : { status: existing.status },
      after: {
        status,
        ...(note && { rejectionNote: note }),
        ...(repriced && { total: repriced.total, validUntil: repriced.validUntil.toISOString() }),
      },
    });
  }

  /**
   * Los precios del día para reenviar una cotización con la validez cumplida
   * (F27·7, D40): cada renglón vuelve a pasar por el motor con el cliente y el
   * canal de hoy, como al crearla, y la validez arranca de nuevo. Lo demás no
   * cambia: renglones, cantidades, descripciones, colores y descuento.
   */
  private async reprice(existing: StatusChangeRow, now: Date): Promise<RepricedQuote> {
    try {
      const inputs = existing.items.map(toItemInput);
      const customerCtx = existing.customerId
        ? await this.resolveCustomerContext(existing.customerId, inputs)
        : null;
      const cache = this.newBuildCache();
      const built = await Promise.all(
        inputs.map((item) => this.buildItemRow(item, existing.channelId, customerCtx, cache)),
      );
      const { roundingStep } = await cache.getGlobals();
      const subtotal = built.reduce((acc, b) => acc + Number(b.row.lineTotal), 0);
      const total = roundPriceUp(Math.max(subtotal - dec(existing.discount), 0), roundingStep);
      return {
        subtotal,
        total,
        validUntil: quoteValidUntil(now),
        customerProfileSnapshot: customerCtx
          ? (customerCtx.snapshot as unknown as Prisma.InputJsonValue)
          : null,
        items: built.map(({ row }, i) => ({
          id: existing.items[i]!.id,
          data: {
            unitCost: row.unitCost,
            unitPrice: row.unitPrice,
            unitProfit: row.unitProfit,
            lineTotal: row.lineTotal,
            adhocPayload: row.adhocPayload,
            pricingBreakdown: row.pricingBreakdown,
          },
        })),
      };
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() < 500) {
        throw new BadRequestException(
          `No se pudo recalcular la cotización con los precios de hoy (${error.message.replace(/\.$/, '')}). ` +
            'Hacé una nueva con "Usar como base".',
        );
      }
      throw error;
    }
  }

  /**
   * Imputa (o revierte) las cantidades de los items PRODUCT al
   * `CustomerMonthlyVolume` del mes en que se creó la cotización.
   *
   * Imputación por categoría:
   *  - Si el cliente tiene asociada la categoría exacta del producto (o la
   *    subcategoría), imputa a esa.
   *  - Si solo tiene la padre asociada, imputa a la padre.
   *  - Si no tiene ninguna que matchee, no imputa (puede ser SPECIAL o
   *    CONSIGNMENT con catálogo abierto sin commitments).
   *
   * El compromiso del mes (`committedQty`) se anota solo si es mayorista: el de
   * un cliente que dejó de serlo no vale (F27·6), aunque sus unidades se sigan
   * contando por categoría.
   */
  private async applyMonthlyVolumeDelta(
    tx: Prisma.TransactionClient,
    customerId: string,
    items: Array<{
      productId: string | null;
      quantity: Prisma.Decimal;
      product: { categoryId: string | null; category: { parentId: string | null } | null } | null;
    }>,
    referenceDate: Date,
    sign: 1 | -1,
  ): Promise<void> {
    const monthStart = startOfBusinessMonth(referenceDate);
    const commitments = await tx.customerCategoryCommitment.findMany({
      where: { customerId },
      select: {
        categoryId: true,
        monthlyCommitmentQty: true,
        customer: { select: { type: true } },
      },
    });
    if (commitments.length === 0) return;

    const associatedIds = new Set(commitments.map((c) => c.categoryId));
    const commitmentsByCategory = new Map(commitments.map((c) => [c.categoryId, c]));

    // Acumulamos por categoría destino.
    const deltaByCategory = new Map<string, number>();
    for (const item of items) {
      if (!item.productId || !item.product?.categoryId) continue;
      const directCat = item.product.categoryId;
      const parentCat = item.product.category?.parentId ?? null;
      let target: string | null = null;
      if (associatedIds.has(directCat)) target = directCat;
      else if (parentCat && associatedIds.has(parentCat)) target = parentCat;
      if (!target) continue;
      const qty = Number(item.quantity) * sign;
      deltaByCategory.set(target, (deltaByCategory.get(target) ?? 0) + qty);
    }

    for (const [categoryId, delta] of deltaByCategory) {
      const commitment = commitmentsByCategory.get(categoryId);
      const committedQty =
        commitment && hasWholesaleTerms(commitment.customer.type)
          ? commitment.monthlyCommitmentQty
          : null;
      const existing = await tx.customerMonthlyVolume.findUnique({
        where: {
          customerId_categoryId_monthStart: { customerId, categoryId, monthStart },
        },
      });
      if (existing) {
        const next = Math.max(0, Number(existing.unitsSold) + delta);
        await tx.customerMonthlyVolume.update({
          where: { id: existing.id },
          data: { unitsSold: next, committedQty },
        });
      } else if (delta > 0) {
        await tx.customerMonthlyVolume.create({
          data: {
            customerId,
            categoryId,
            monthStart,
            unitsSold: delta,
            committedQty,
            unfulfilled: false,
          },
        });
      }
      // Si delta < 0 y no hay row, lo ignoramos (no había nada que descontar).
    }
  }

  async remove(id: string, actorId: string): Promise<void> {
    const q = await this.prisma.quote.findUnique({ where: { id } });
    if (!q) throw new NotFoundException('Cotización inexistente');
    if (q.status !== QuoteStatus.DRAFT) {
      throw new BadRequestException('Solo se pueden eliminar cotizaciones en borrador');
    }
    await this.prisma.quote.delete({ where: { id } });
    // El borrado es la única mutación de cotización que no dejaba rastro.
    await this.audit.record({
      actorId,
      entity: 'Quote',
      entityId: id,
      action: 'delete',
      before: { code: q.code, status: q.status, total: dec(q.total) },
      after: null,
    });
  }

  /** Compute (cost, price, profit) for an arbitrary item without persisting — used by the live preview. */
  async previewItem(
    item: QuoteItemInput,
    channelId: string | null,
    customerId: string | null = null,
  ): Promise<QuoteItemPreviewDto> {
    const customerCtx = customerId ? await this.resolveCustomerContext(customerId, [item]) : null;
    // El cliente ya no lleva canal default — el form siempre manda channelId.
    const effectiveChannel = channelId ?? null;
    const { row, cost, line, keychain } = await this.buildItemRow(
      item,
      effectiveChannel,
      customerCtx,
    );
    const designSurcharge =
      row.adhocPayload &&
      typeof row.adhocPayload === 'object' &&
      'designSurcharge' in row.adhocPayload &&
      typeof (row.adhocPayload as { designSurcharge?: unknown }).designSurcharge === 'number'
        ? (row.adhocPayload as { designSurcharge: number }).designSurcharge
        : 0;
    return {
      unitCost: Number(row.unitCost),
      unitPrice: Number(row.unitPrice),
      unitProfit: Number(row.unitProfit ?? 0),
      lineTotal: Number(row.lineTotal),
      designSurcharge,
      warnings: collectWarnings(cost, line),
      ...(keychain ? { keychain } : {}),
    };
  }

  /**
   * Tabla "Precios por escala" del cotizador de llaveros (F24·1): el precio de un
   * llavero suelto (piezas individuales, markup de 1-4) y, en cada escala desde la
   * primera tanda, el precio de una tanda con su markup. No persiste nada.
   */
  async keychainMatrix(input: {
    channelId: string;
    customerId?: string | null;
    payload: AdhocItemPayload;
  }): Promise<{
    batchSize: number;
    individualPrice: number;
    tiers: Array<{
      tierId: string;
      tierLabel: string;
      minQty: number;
      maxQty: number | null;
      markupPct: number;
      batchPrice: number | null;
    }>;
    warnings: string[];
  }> {
    const cache = this.newBuildCache();
    const [tiers, batchSize] = await Promise.all([cache.getScaleTiers(), cache.getBatchSize()]);
    const individualTier = KeychainScaleTiersService.resolveApplicable(tiers, 1);
    if (!individualTier) return { batchSize, individualPrice: 0, tiers: [], warnings: [] };

    const customerCtx = input.customerId
      ? await this.resolveCustomerContext(input.customerId, [])
      : null;
    const costs = await this.keychainCosts(input.payload, batchSize);
    const individual = await this.keychainPrice(
      costs.individual,
      individualTier.markupPct,
      0,
      input.channelId,
      customerCtx,
      cache,
    );
    const rows = await Promise.all(
      tiers.map(async (t) => {
        const hasBatches = t.maxQty == null || t.maxQty >= batchSize;
        const batch =
          costs.batch && hasBatches
            ? await this.keychainPrice(
                costs.batch,
                t.markupPct,
                0,
                input.channelId,
                customerCtx,
                cache,
              )
            : null;
        return {
          tierId: t.id,
          tierLabel: KeychainScaleTiersService.tierLabel(t),
          minQty: t.minQty,
          maxQty: t.maxQty,
          markupPct: t.markupPct,
          batchPrice: batch?.unitPrice ?? null,
        };
      }),
    );
    return {
      batchSize,
      individualPrice: individual.unitPrice,
      tiers: rows,
      warnings: collectWarnings(costs.individual, individual.line),
    };
  }

  // ----- internals -----

  /** Caché de lecturas globales, una por invocación pública. */
  private newBuildCache(): QuoteBuildCache {
    return new QuoteBuildCache({
      globals: () => this.pricing.loadGlobals(),
      scaleTiers: () => this.keychainScaleTiers.list(),
      batchSize: () => this.loadKeychainBatchSize(),
      designHourCost: async () => {
        const param = await this.prisma.globalParam.findUnique({
          where: { key: 'design_hour_cost' },
        });
        return param ? Number(param.value) : 0;
      },
    });
  }

  /**
   * Construye la fila de ítem lista para persistir y devuelve, aparte, el
   * desglose que la produjo. El desglose se necesita en el preview: hasta ahora
   * `previewItem` devolvía `warnings: []` literal y las advertencias del motor
   * (filamento sin precio vigente, comisión de marketplace faltante, comisión +
   * impuestos ≥ 100%) se descartaban justo en la pantalla donde el vendedor
   * arma la cotización.
   */
  private async buildItemRow(
    item: QuoteItemInput,
    channelId: string | null,
    customerCtx: ResolvedCustomerContext | null,
    cache: QuoteBuildCache = this.newBuildCache(),
  ): Promise<BuiltItemRow> {
    if (item.type === 'PRODUCT') {
      const product = await this.prisma.product.findUnique({ where: { id: item.productId } });
      if (!product) throw new NotFoundException(`Producto ${item.productId} inexistente`);

      const cost = await this.costing.forProduct(item.productId);

      // Si hay cliente, resolvemos su profile para este producto
      // (puede tener custom markup, tier piso por categoría, etc.).
      const profile = customerCtx
        ? await this.customers.resolveProductProfile(
            customerCtx.customer.id,
            item.productId,
            customerCtx.customer,
          )
        : null;

      // Recombinamos los componentes del costo si el profile pide
      // skipMarketing/skipReinvestment (afecta fabricationPrice).
      const adjustedCost = profile
        ? this.pricing.applyCustomerCostAdjustments(cost, profile)
        : {
            fabricationPrice: cost.fabricationPrice,
            otherMaterialsWithReplenishment: cost.materials.totalWithReplenishment,
          };

      const { unitPrice, unitProfit, line, roundingStep } = await this.computeUnitPrice(
        {
          fabricationPrice: adjustedCost.fabricationPrice,
          otherMaterialsWithReplenishment: adjustedCost.otherMaterialsWithReplenishment,
          totalCost: adjustedCost.fabricationPrice + adjustedCost.otherMaterialsWithReplenishment,
        },
        channelId,
        item.productId,
        item.quantity,
        profile,
        0,
        null,
        cache,
      );
      const lineTotal = unitPrice * item.quantity;

      const breakdown: QuoteItemPricingBreakdown = {
        cost,
        price: line,
        context: {
          customerAdjusted: adjustedCost.fabricationPrice !== cost.fabricationPrice,
          fabricationPriceUsed: adjustedCost.fabricationPrice,
          roundingStep,
        },
      };

      return {
        row: {
          productId: item.productId,
          description: item.description ?? product.name,
          quantity: item.quantity,
          // Costo AJUSTADO, la misma base sobre la que se calculó el precio.
          // Antes se persistía `cost.totalCost` (sin ajustar) mientras el precio
          // salía de `adjustedCost`: para clientes con skipMarketing o
          // skipReinvestment los dos números quedaban sobre bases distintas y
          // cualquier margen derivado de la cotización guardada salía inflado.
          unitCost: adjustedCost.fabricationPrice + adjustedCost.otherMaterialsWithReplenishment,
          unitPrice,
          unitProfit,
          lineTotal,
          pricingBreakdown: breakdown as unknown as Prisma.InputJsonValue,
        },
        cost,
        line,
      };
    }

    // ADHOC. Los llaveros personalizados se cotizan por tandas y sueltos (F24·1).
    if (item.payload.templateKind === 'KEYCHAIN') {
      return this.buildKeychainRow(item, channelId, customerCtx, cache);
    }

    const designHourCost = await cache.getDesignHourCost();
    const costingPieces = item.payload.pieces;

    const cost = await this.costing.forAdhoc({
      description: item.description,
      pieces: costingPieces,
      materials: item.payload.materials,
      assemblyMinutes: item.payload.assemblyMinutes,
      managementMinutes: item.payload.managementMinutes,
    });
    const designMinutes = item.payload.designMinutes ?? 0;
    const designRaw = (designMinutes / 60) * designHourCost;
    // Para ADHOC el cliente no tiene categoría que matchear, así que solo
    // aplican los flags globales (skipMarketing/skipChannelCommission/etc.).
    // No hay tier piso ni custom markup por producto.
    const profile = adhocProfile(customerCtx);
    const adjustedCost = this.adjustAdhocCost(cost, customerCtx);
    const { unitPrice, unitProfit, designSurcharge, line, roundingStep } =
      await this.computeUnitPrice(
        {
          fabricationPrice: adjustedCost.fabricationPrice,
          otherMaterialsWithReplenishment: adjustedCost.otherMaterialsWithReplenishment,
          totalCost: adjustedCost.fabricationPrice + adjustedCost.otherMaterialsWithReplenishment,
        },
        channelId,
        null,
        item.quantity,
        profile,
        designRaw,
        null,
        cache,
      );
    // El cargo de diseño es plano por línea (no escala con la cantidad)
    // pero forma parte del lineTotal para que paye comisión + régimen
    // y se incluya en el subtotal / descuento de la cotización.
    const lineTotal = unitPrice * item.quantity + designSurcharge;

    // Persistimos designMinutes + designSurcharge en el payload JSON: así el PDF
    // muestra el desglose exacto que se firmó aunque el global param cambie después.
    const persistedPayload: AdhocItemPayload = {
      ...(await this.withNames(item.payload)),
      designMinutes,
      designSurcharge,
    };

    const breakdown: QuoteItemPricingBreakdown = {
      cost,
      price: line,
      context: {
        ...(designRaw > 0 ? { designRaw, designSurcharge } : {}),
        customerAdjusted: adjustedCost.fabricationPrice !== cost.fabricationPrice,
        fabricationPriceUsed: adjustedCost.fabricationPrice,
        roundingStep,
      },
    };

    return {
      row: {
        productId: null,
        description: item.description,
        quantity: item.quantity,
        // Ver comentario en la rama PRODUCT: mismo criterio.
        unitCost: adjustedCost.fabricationPrice + adjustedCost.otherMaterialsWithReplenishment,
        unitPrice,
        unitProfit,
        lineTotal,
        adhocPayload: persistedPayload as unknown as Prisma.InputJsonValue,
        pricingBreakdown: breakdown as unknown as Prisma.InputJsonValue,
      },
      cost,
      line,
    };
  }

  /** Lee `keychain_batch_size` (default 5). Tamaño de la placa de llaveros. */
  private async loadKeychainBatchSize(): Promise<number> {
    const param = await this.prisma.globalParam.findUnique({
      where: { key: 'keychain_batch_size' },
    });
    return param ? Math.max(1, Math.floor(Number(param.value))) : 5;
  }

  /**
   * Llavero personalizado (F24·1, D24). Las tandas completas se cobran al precio de
   * tanda: la placa entera, más insumos, armado y gestión por `keychain_batch_size`,
   * con el markup de la escala de la cantidad total y redondeado por tanda. El resto
   * se cobra al precio individual: las piezas de un llavero, con el markup de la
   * escala 1-4. El diseño es un cargo único. Se guarda un solo ítem; tandas, sueltos
   * y sus precios van al desglose.
   */
  private async buildKeychainRow(
    item: AdhocItemInput,
    channelId: string | null,
    customerCtx: ResolvedCustomerContext | null,
    cache: QuoteBuildCache,
  ): Promise<BuiltItemRow> {
    if (!Number.isInteger(item.quantity) || item.quantity < 1) {
      throw new BadRequestException('La cantidad de llaveros debe ser un entero ≥ 1');
    }
    const [designHourCost, batchSize, scaleTiers] = await Promise.all([
      cache.getDesignHourCost(),
      cache.getBatchSize(),
      cache.getScaleTiers(),
    ]);
    const scale = KeychainScaleTiersService.resolveApplicable(scaleTiers, item.quantity);
    const individualTier = KeychainScaleTiersService.resolveApplicable(scaleTiers, 1);
    if (!scale || !individualTier) {
      throw new BadRequestException(
        `Sin escala de llavero para la cantidad ${item.quantity}. Revisá la grilla en /parametros.`,
      );
    }
    const lot = splitKeychainLot(item.quantity, batchSize);
    const costs = await this.keychainCosts(item.payload, batchSize);
    if (lot.batches > 0 && !costs.batch) {
      throw new BadRequestException(
        `Cargá las piezas de la tanda: con ${batchSize} o más llaveros, las tandas se cobran por su placa.`,
      );
    }

    const designMinutes = item.payload.designMinutes ?? 0;
    const designRaw = (designMinutes / 60) * designHourCost;
    const individual = await this.keychainPrice(
      costs.individual,
      individualTier.markupPct,
      designRaw,
      channelId,
      customerCtx,
      cache,
    );
    const batch =
      lot.batches > 0
        ? await this.keychainPrice(costs.batch!, scale.markupPct, 0, channelId, customerCtx, cache)
        : null;
    const designSurcharge = individual.designSurcharge;
    const goods = keychainLotTotal(lot, batch?.unitPrice ?? 0, individual.unitPrice);
    const lineTotal = goods + designSurcharge;
    // Promedio por llavero: las tandas pesan por sus unidades y los sueltos por los suyos.
    const perUnit = (batchValue: number, individualValue: number) =>
      cents((lot.batches * batchValue + lot.loose * individualValue) / item.quantity);
    const baseCost = (b: {
      adjusted: { fabricationPrice: number; otherMaterialsWithReplenishment: number };
    }) => b.adjusted.fabricationPrice + b.adjusted.otherMaterialsWithReplenishment;

    const scaleLabel = KeychainScaleTiersService.tierLabel(scale);
    const persistedPayload: AdhocItemPayload = {
      ...(await this.withNames(item.payload)),
      designMinutes,
      designSurcharge,
      templateKind: 'KEYCHAIN',
      batchSize,
      batches: lot.batches,
      loose: lot.loose,
      appliedMarkupPct: scale.markupPct,
      tierLabel: scaleLabel,
    };
    const main = batch ?? individual;
    const breakdown: QuoteItemPricingBreakdown = {
      cost: main.cost,
      price: main.line,
      context: {
        scaleLabel,
        scaleMarkupPct: scale.markupPct,
        batchSize,
        ...(designRaw > 0 ? { designRaw, designSurcharge } : {}),
        customerAdjusted: main.adjusted.fabricationPrice !== main.cost.fabricationPrice,
        fabricationPriceUsed: main.adjusted.fabricationPrice,
        roundingStep: main.roundingStep,
      },
      keychain: {
        batchSize,
        batches: lot.batches,
        loose: lot.loose,
        scaleLabel,
        scaleMarkupPct: scale.markupPct,
        individualMarkupPct: individualTier.markupPct,
        batchPrice: batch?.unitPrice ?? null,
        individualPrice: individual.unitPrice,
        batch: batch ? { cost: batch.cost, price: batch.line } : null,
        individual: { cost: individual.cost, price: individual.line },
      },
    };

    return {
      row: {
        productId: null,
        description: item.description,
        quantity: item.quantity,
        unitCost: perUnit(batch ? baseCost(batch) : 0, baseCost(individual)),
        unitPrice: cents(goods / item.quantity),
        unitProfit: perUnit(batch ? batch.unitProfit : 0, individual.unitProfit),
        lineTotal,
        adhocPayload: persistedPayload as unknown as Prisma.InputJsonValue,
        pricingBreakdown: breakdown as unknown as Prisma.InputJsonValue,
      },
      cost: main.cost,
      line: main.line,
      keychain: {
        batchSize,
        batches: lot.batches,
        loose: lot.loose,
        scaleLabel,
        batchPrice: batch?.unitPrice ?? null,
        individualPrice: individual.unitPrice,
      },
    };
  }

  /**
   * Las dos bases de un llavero personalizado (F24·1): un llavero con sus piezas
   * individuales, y una tanda con la placa entera más insumos, armado y gestión por
   * cada llavero de la tanda. Sin piezas individuales no hay precio de los sueltos.
   */
  private async keychainCosts(payload: AdhocItemPayload, batchSize: number) {
    const individualPieces = payload.individualPieces ?? [];
    if (individualPieces.length === 0) {
      throw new BadRequestException(
        'Cargá las piezas de un llavero individual: definen el precio de los sueltos.',
      );
    }
    const [individual, batch] = await Promise.all([
      this.costing.forAdhoc({
        pieces: individualPieces,
        materials: payload.materials,
        assemblyMinutes: payload.assemblyMinutes,
        managementMinutes: payload.managementMinutes,
      }),
      payload.pieces.length > 0
        ? this.costing.forAdhoc({
            pieces: payload.pieces,
            materials: payload.materials.map((m) => ({ ...m, quantity: m.quantity * batchSize })),
            assemblyMinutes: payload.assemblyMinutes * batchSize,
            managementMinutes: payload.managementMinutes * batchSize,
          })
        : Promise.resolve(null),
    ]);
    return { individual, batch };
  }

  /** Precio de una base de llavero con el markup de una escala y los ajustes del cliente. */
  private async keychainPrice(
    cost: CostingResult,
    markupPct: number,
    designRaw: number,
    channelId: string | null,
    customerCtx: ResolvedCustomerContext | null,
    cache: QuoteBuildCache,
  ) {
    const adjusted = this.adjustAdhocCost(cost, customerCtx);
    const priced = await this.computeUnitPrice(
      {
        ...adjusted,
        totalCost: adjusted.fabricationPrice + adjusted.otherMaterialsWithReplenishment,
      },
      channelId,
      null,
      1,
      adhocProfile(customerCtx),
      designRaw,
      markupPct,
      cache,
    );
    return { cost, adjusted, ...priced };
  }

  /** Costo recombinado si el cliente pide saltear marketing o reinversión. */
  private adjustAdhocCost(cost: CostingResult, customerCtx: ResolvedCustomerContext | null) {
    return customerCtx
      ? this.pricing.applyCustomerCostAdjustments(cost, {
          skipMarketing: customerCtx.customer.skipMarketing,
          skipReinvestment: customerCtx.customer.skipReinvestment,
        })
      : {
          fabricationPrice: cost.fabricationPrice,
          otherMaterialsWithReplenishment: cost.materials.totalWithReplenishment,
        };
  }

  /**
   * Snapshot de nombres de filamento e insumo: el PDF y el detalle listan los
   * componentes con el nombre que vio el cliente aunque después se borre el material.
   * El payload se guarda sin dividir: la división por tanda existe solo en el costeo.
   */
  private async withNames(payload: AdhocItemPayload): Promise<AdhocItemPayload> {
    const allIds = new Set<string>();
    for (const p of payload.pieces) if (p.filamentId) allIds.add(p.filamentId);
    for (const p of payload.individualPieces ?? []) if (p.filamentId) allIds.add(p.filamentId);
    for (const m of payload.materials) if (m.materialId) allIds.add(m.materialId);
    const names = new Map<string, string>();
    if (allIds.size > 0) {
      const materials = await this.prisma.material.findMany({
        where: { id: { in: [...allIds] } },
        select: { id: true, name: true },
      });
      for (const m of materials) names.set(m.id, m.name);
    }
    return {
      ...payload,
      pieces: payload.pieces.map((p) => ({ ...p, filamentName: names.get(p.filamentId) })),
      ...(payload.individualPieces
        ? {
            individualPieces: payload.individualPieces.map((p) => ({
              ...p,
              filamentName: names.get(p.filamentId),
            })),
          }
        : {}),
      materials: payload.materials.map((m) => ({ ...m, materialName: names.get(m.materialId) })),
    };
  }

  private async computeUnitPrice(
    cost: {
      fabricationPrice: number;
      otherMaterialsWithReplenishment: number;
      totalCost: number;
    },
    channelId: string | null,
    productId: string | null,
    quantity: number,
    customerProfile: CustomerPricingProfile | null = null,
    designRawAmount = 0,
    /** Override explícito de markup (p.ej. tier de llaveros). Pisa el target. */
    markupOverridePct: number | null = null,
    cache: QuoteBuildCache = this.newBuildCache(),
  ): Promise<{
    unitPrice: number;
    unitProfit: number;
    designSurcharge: number;
    /** PriceLine del motor (para el snapshot de desglose). null sin canal. */
    line: PriceLine | null;
    /** Paso de redondeo aplicado (0 sin canal / sin redondeo). */
    roundingStep: number;
  }> {
    if (!channelId) {
      // Sin canal el precio = costo total (caller puede sobreescribir).
      // El profit no se puede calcular sin markup del producto, queda 0.
      // El surcharge tampoco aplica sin canal: se devuelve crudo (sin gross-up).
      return {
        unitPrice: cost.totalCost,
        unitProfit: 0,
        designSurcharge: designRawAmount,
        line: null,
        roundingStep: 0,
      };
    }

    const channel = await this.prisma.channel.findUnique({ where: { id: channelId } });
    if (!channel) throw new NotFoundException('Canal inexistente');

    // Tier piso del cliente: si está definido, resolvemos la tier que aplica
    // como si la cantidad fuera al menos `minTierQty`.
    const effectiveQty =
      customerProfile?.minTierQty != null
        ? Math.max(quantity, customerProfile.minTierQty)
        : quantity;

    // Para resolver tiers del producto: leemos su categoryId y le pedimos a
    // CategoryTiersService la tier que cubre la qty (con herencia padre).
    const product = productId
      ? await this.prisma.product.findUnique({
          where: { id: productId },
          select: { categoryId: true, category: { select: { name: true } } },
        })
      : null;

    // Para ADHOC libre (sin producto ni override) cargamos el markup default
    // de cotización a medida del global param. Sin esto el motor usaría 0%
    // y se vendería al costo.
    const needsAdhocDefault = !product && markupOverridePct == null;
    const [tier, productChannel, globals, baseMarkup, adhocDefaultParam] = await Promise.all([
      product
        ? this.categoryTiers.findApplicable(product.categoryId, channelId, effectiveQty)
        : Promise.resolve(null),
      productId
        ? this.prisma.productChannel.findUnique({
            where: { productId_channelId: { productId, channelId } },
          })
        : Promise.resolve(null),
      cache.getGlobals(),
      // null: la categoría no tiene markup base, propio ni heredado (F27·11).
      product
        ? this.pricing.resolveBaseMarkup(product.categoryId).catch(() => null)
        : Promise.resolve(null),
      needsAdhocDefault
        ? this.prisma.globalParam.findUnique({ where: { key: 'adhoc_default_markup_pct' } })
        : Promise.resolve(null),
    ]);

    const adhocDefaultMarkup = needsAdhocDefault
      ? adhocDefaultParam
        ? Math.max(0, Number(adhocDefaultParam.value))
        : 60
      : 0;

    const cfg = this.pricing.toConfig(channel);
    const productInputs = {
      // Resolución del markup que ve el motor:
      //   - Con producto: baseMarkup de la categoría (con fallback al padre).
      //     Si hay tier que cubra qty, lo pisa vía tierOverrides abajo.
      //   - Sin producto, sin override de keychain: adhocDefaultMarkup del
      //     global param (default 60%).
      //   - customMarkupPct del cliente pisa todo internamente en el motor.
      targetMarkupPct: product ? (baseMarkup ?? 0) : adhocDefaultMarkup,
      marketplaceCommissionPct:
        productChannel && productChannel.commissionPct
          ? Number(productChannel.commissionPct)
          : null,
      // Sin markup base, el precio sale al 0 %: el motor lo avisa si tampoco
      // hay escala ni markup propio del cliente (F27·11).
      categoryWithoutMarkup: product && baseMarkup == null ? product.category.name : null,
    };
    // Precedencia: markupOverridePct (caller, p.ej. tier de llaveros)
    //   > tier resuelta de la categoría del producto > baseMarkup del target.
    const tierOverrides =
      markupOverridePct != null
        ? { markupPct: markupOverridePct }
        : tier
          ? { markupPct: tier.markupPct }
          : {};
    const line = this.engine.price(
      {
        fabricationPrice: cost.fabricationPrice,
        otherMaterialsWithReplenishment: cost.otherMaterialsWithReplenishment,
      },
      cfg,
      productInputs,
      globals,
      tierOverrides,
      customerProfile ?? {},
    );
    const designSurcharge = this.engine.surcharge(
      designRawAmount,
      cfg,
      globals,
      customerProfile ?? {},
    );
    return {
      unitPrice: line.finalPrice,
      unitProfit: line.profit,
      designSurcharge,
      line,
      roundingStep: globals.roundingStep ?? 0,
    };
  }

  /**
   * Q-YYYY-NNNN para productos de catálogo, R-YYYY-NNNN para instantáneas
   * (Rápida). Reservado atómicamente — ver DocumentCodeService.
   */
  private nextCode(type: QuoteType): Promise<string> {
    const letter = type === QuoteType.ADHOC ? 'R' : 'Q';
    return this.codes.next('QUOTE', letter);
  }

  private isValidTransition(from: QuoteStatus, to: QuoteStatus): boolean {
    const allowed: Record<QuoteStatus, QuoteStatus[]> = {
      DRAFT: [QuoteStatus.SENT, QuoteStatus.REJECTED, QuoteStatus.EXPIRED],
      SENT: [QuoteStatus.ACCEPTED, QuoteStatus.REJECTED, QuoteStatus.EXPIRED, QuoteStatus.DRAFT],
      ACCEPTED: [],
      REJECTED: [QuoteStatus.DRAFT],
      EXPIRED: [QuoteStatus.DRAFT],
    };
    return allowed[from]?.includes(to) ?? false;
  }

  private toDto(
    q: {
      id: string;
      code: string;
      type: QuoteType;
      status: QuoteStatus;
      customerName: string;
      customerEmail: string | null;
      customerPhone: string | null;
      customerNotes: string | null;
      customerId: string | null;
      customerProfileSnapshot: Prisma.JsonValue;
      channelId: string | null;
      channel?: { name: string } | null;
      withInvoice: boolean;
      subtotal: Prisma.Decimal;
      discount: Prisma.Decimal;
      total: Prisma.Decimal;
      validUntil: Date | null;
      notes: string | null;
      rejectionNote: string | null;
      createdById: string | null;
      externalId: string | null;
      createdAt: Date;
      webQuoteRequest?: { id: string } | null;
      items: Array<{
        id: string;
        productId: string | null;
        description: string;
        quantity: Prisma.Decimal;
        unitCost: Prisma.Decimal;
        unitPrice: Prisma.Decimal;
        unitProfit: Prisma.Decimal;
        lineTotal: Prisma.Decimal;
        adhocPayload: Prisma.JsonValue;
        pricingBreakdown?: Prisma.JsonValue;
      }>;
    },
    includeBreakdown = false,
  ): QuoteDto {
    const items: QuoteItemDto[] = q.items.map((i) => ({
      id: i.id,
      productId: i.productId,
      description: i.description,
      quantity: dec(i.quantity),
      unitCost: dec(i.unitCost),
      unitPrice: dec(i.unitPrice),
      unitProfit: dec(i.unitProfit),
      lineTotal: dec(i.lineTotal),
      adhocPayload:
        i.adhocPayload && typeof i.adhocPayload === 'object'
          ? (i.adhocPayload as unknown as AdhocItemPayload)
          : null,
      // Solo se expone a usuarios con permiso (gate en el controller).
      pricingBreakdown:
        includeBreakdown && i.pricingBreakdown && typeof i.pricingBreakdown === 'object'
          ? (i.pricingBreakdown as unknown as QuoteItemPricingBreakdown)
          : null,
      colors: [],
    }));
    return {
      id: q.id,
      code: q.code,
      type: q.type,
      status: q.status,
      customerName: q.customerName,
      customerEmail: q.customerEmail,
      customerPhone: q.customerPhone,
      customerNotes: q.customerNotes,
      customerId: q.customerId,
      customerProfileSnapshot:
        q.customerProfileSnapshot && typeof q.customerProfileSnapshot === 'object'
          ? (q.customerProfileSnapshot as Record<string, unknown>)
          : null,
      channelId: q.channelId,
      channelName: q.channel?.name ?? null,
      withInvoice: q.withInvoice,
      subtotal: dec(q.subtotal),
      discount: dec(q.discount),
      total: dec(q.total),
      validUntil: q.validUntil,
      notes: q.notes,
      rejectionNote: q.rejectionNote,
      createdById: q.createdById,
      webQuoteRequestId: q.webQuoteRequest?.id ?? null,
      fromStore: q.externalId !== null,
      createdAt: q.createdAt,
      itemCount: items.length,
      templateKind: items.some((i) => i.adhocPayload?.templateKind === 'KEYCHAIN')
        ? 'KEYCHAIN'
        : null,
      items,
    };
  }
}

/**
 * Une las advertencias del costeo y las del motor de precios, sin duplicados.
 * Son los avisos que el vendedor necesita ver junto al número: filamento sin
 * precio vigente (se costea en 0), comisión de marketplace sin cargar,
 * comisión + impuestos ≥ 100% o una categoría sin markup para el canal.
 */
function collectWarnings(cost: CostingResult, line: PriceLine | null): string[] {
  return [...new Set([...cost.warnings, ...(line?.warnings ?? [])])];
}
