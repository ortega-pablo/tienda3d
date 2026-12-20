import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, QuoteStatus, WebQuoteRequestStatus } from '@prisma/client';
import type {
  WebQuoteRequestDetailDto,
  WebQuoteRequestListQuery,
  WebQuoteRequestSummaryDto,
  WebQuoteRequestUpdateInput,
} from '@tienda3d/shared';
import { PrismaService } from '@/common/prisma/prisma.service';
import { StorageService } from '@/common/storage/storage.service';
import { dec } from '@/common/utils/decimal';
import { AuditService } from '@/modules/audit/audit.service';
import { OutboxService } from '@/modules/outbox/outbox.service';

const SUMMARY_SELECT = {
  id: true,
  name: true,
  email: true,
  phone: true,
  idea: true,
  status: true,
  attachmentPath: true,
  requestedAt: true,
  quote: { select: { id: true, code: true, status: true } },
} satisfies Prisma.WebQuoteRequestSelect;

type SummaryRow = Prisma.WebQuoteRequestGetPayload<{ select: typeof SUMMARY_SELECT }>;

/** Lo que el cliente ve de la cotización en la tienda (F28·5, D37). */
const STORE_QUOTE_SELECT = {
  code: true,
  status: true,
  total: true,
  validUntil: true,
} satisfies Prisma.QuoteSelect;

type StoreQuote = Prisma.QuoteGetPayload<{ select: typeof STORE_QUOTE_SELECT }>;

/**
 * Las solicitudes de personalización en el panel (plan F15·3): el admin las
 * mira, les cambia el estado, descarga el archivo y las convierte en una
 * cotización a medida, que queda vinculada. Cada cambio de estado le llega al
 * sitio por el outbox, que se lo muestra al cliente en Mi cuenta (F15·4).
 *
 * "Cotizada" es la solicitud con su cotización enviada (F28·5, D37): pasa sola
 * cuando se envía, vuelve a "En análisis" si la cotización vuelve a borrador, y a
 * mano no se marca sin una enviada. Con ella, el aviso lleva la cotización.
 */
@Injectable()
export class WebQuoteRequestsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  async list(query: WebQuoteRequestListQuery): Promise<WebQuoteRequestSummaryDto[]> {
    const rows = await this.prisma.webQuoteRequest.findMany({
      where: query.status ? { status: query.status } : {},
      select: SUMMARY_SELECT,
      orderBy: { requestedAt: 'desc' },
      take: 500,
    });
    return rows.map((r) => this.summary(r));
  }

  /** Para el contador del menú: las nuevas. */
  newCount(): Promise<number> {
    return this.prisma.webQuoteRequest.count({ where: { status: WebQuoteRequestStatus.NEW } });
  }

  async get(id: string): Promise<WebQuoteRequestDetailDto> {
    const r = await this.prisma.webQuoteRequest.findUnique({
      where: { id },
      select: {
        ...SUMMARY_SELECT,
        customerId: true,
        attachmentName: true,
        attachmentType: true,
        attachmentSize: true,
        adminNote: true,
      },
    });
    if (!r) throw new NotFoundException('Solicitud inexistente');
    return {
      ...this.summary(r),
      idea: r.idea,
      customerId: r.customerId,
      attachment: r.attachmentPath
        ? { name: r.attachmentName ?? 'archivo', type: r.attachmentType, size: r.attachmentSize }
        : null,
      adminNote: r.adminNote,
      quote: r.quote,
    };
  }

  async update(
    id: string,
    input: WebQuoteRequestUpdateInput,
    actorId: string,
  ): Promise<WebQuoteRequestDetailDto> {
    const found = await this.prisma.webQuoteRequest.findUnique({
      where: { id },
      select: {
        externalId: true,
        status: true,
        adminNote: true,
        quote: { select: STORE_QUOTE_SELECT },
      },
    });
    if (!found) throw new NotFoundException('Solicitud inexistente');
    const { externalId, quote, ...before } = found;
    const toQuoted =
      input.status === WebQuoteRequestStatus.QUOTED &&
      before.status !== WebQuoteRequestStatus.QUOTED;
    if (toQuoted && !isSent(quote)) {
      throw new ConflictException('Para marcarla Cotizada, primero enviá su cotización.');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.webQuoteRequest.update({ where: { id }, data: input });
      if (input.status && input.status !== before.status) {
        await this.statusChanged(tx, externalId, input.status, quote);
      }
    });
    await this.audit.record({
      actorId,
      entity: 'WebQuoteRequest',
      entityId: id,
      action: 'update',
      before,
      after: input,
    });
    return this.get(id);
  }

  /** El archivo, para descargarlo desde el panel. */
  async attachment(id: string): Promise<{ path: string; name: string; type: string }> {
    const r = await this.prisma.webQuoteRequest.findUnique({
      where: { id },
      select: { attachmentPath: true, attachmentName: true, attachmentType: true },
    });
    if (!r?.attachmentPath) throw new NotFoundException('La solicitud no tiene archivo');
    return {
      path: await this.storage.resolveExisting('private', r.attachmentPath),
      name: r.attachmentName ?? 'archivo',
      type: r.attachmentType || 'application/octet-stream',
    };
  }

  /** Antes de armar la cotización: que exista y que todavía no tenga una. */
  async assertQuotable(id: string): Promise<void> {
    const r = await this.prisma.webQuoteRequest.findUnique({
      where: { id },
      select: { quoteId: true },
    });
    if (!r) throw new NotFoundException('Solicitud inexistente');
    if (r.quoteId) throw new ConflictException('Esta solicitud ya tiene su cotización.');
  }

  /**
   * Vincula la cotización recién creada, en la transacción que la crea: si otra
   * cotización la ganó, no se crea esta. Nace en borrador, así que la solicitud
   * queda "En análisis" hasta que se envíe (F28·5, D37).
   */
  async linkQuote(tx: Prisma.TransactionClient, id: string, quoteId: string): Promise<void> {
    const request = await tx.webQuoteRequest.findUnique({
      where: { id },
      select: { externalId: true, status: true },
    });
    const linked = await tx.webQuoteRequest.updateMany({
      where: { id, quoteId: null },
      data: { quoteId, status: WebQuoteRequestStatus.IN_REVIEW },
    });
    if (!request || linked.count === 0) {
      throw new ConflictException('Esta solicitud ya tiene su cotización.');
    }
    if (request.status !== WebQuoteRequestStatus.IN_REVIEW) {
      await this.statusChanged(tx, request.externalId, WebQuoteRequestStatus.IN_REVIEW, null);
    }
  }

  /**
   * La cotización de una solicitud cambió de estado (F28·5, D37), en la misma
   * transacción. Enviarla deja la solicitud "Cotizada" y la tienda se la manda al
   * cliente; volverla a borrador la deja "En análisis". Mientras la solicitud esté
   * Cotizada, cada cambio de la cotización (aceptada, rechazada, vencida) le llega
   * al sitio, que lo muestra en Mis solicitudes.
   */
  async quoteStatusChanged(
    tx: Prisma.TransactionClient,
    quoteId: string,
    quote: StoreQuote,
  ): Promise<void> {
    const request = await tx.webQuoteRequest.findUnique({
      where: { quoteId },
      select: { id: true, externalId: true, status: true },
    });
    if (!request) return;
    const status =
      quote.status === QuoteStatus.SENT
        ? WebQuoteRequestStatus.QUOTED
        : quote.status === QuoteStatus.DRAFT && request.status === WebQuoteRequestStatus.QUOTED
          ? WebQuoteRequestStatus.IN_REVIEW
          : request.status;
    if (status !== request.status) {
      await tx.webQuoteRequest.update({ where: { id: request.id }, data: { status } });
    }
    if (status !== request.status || status === WebQuoteRequestStatus.QUOTED) {
      await this.statusChanged(tx, request.externalId, status, quote);
    }
  }

  /**
   * Aviso al sitio del estado nuevo (§5.5); `changedAt` ordena los avisos. Con la
   * solicitud Cotizada lleva la cotización enviada: código, estado, total y validez
   * (F28·5); si no, `quote` va en null.
   */
  private statusChanged(
    tx: Prisma.TransactionClient,
    externalId: string,
    status: WebQuoteRequestStatus,
    quote: StoreQuote | null,
  ): Promise<void> {
    return this.outbox.enqueue(tx, 'quote_request.status_changed', {
      externalId,
      status,
      quote:
        status === WebQuoteRequestStatus.QUOTED && quote && isSent(quote)
          ? {
              code: quote.code,
              status: quote.status,
              totalCents: Math.round(dec(quote.total) * 100),
              validUntil: quote.validUntil?.toISOString() ?? null,
            }
          : null,
      changedAt: new Date().toISOString(),
    });
  }

  private summary(r: SummaryRow): WebQuoteRequestSummaryDto {
    const idea = r.idea.replace(/\s+/g, ' ').trim();
    return {
      id: r.id,
      name: r.name,
      email: r.email,
      phone: r.phone,
      ideaPreview: idea.length > 140 ? `${idea.slice(0, 139)}…` : idea,
      status: r.status,
      hasAttachment: r.attachmentPath !== null,
      requestedAt: r.requestedAt.toISOString(),
      quoteCode: r.quote?.code ?? null,
    };
  }
}

/** Enviada (y después aceptada, rechazada o vencida): la que el cliente puede ver. */
function isSent(quote: { status: QuoteStatus } | null): boolean {
  return quote !== null && quote.status !== QuoteStatus.DRAFT;
}
