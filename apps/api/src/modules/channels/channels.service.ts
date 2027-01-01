import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ChannelKind, InvoiceType, Prisma, TaxMode } from '@prisma/client';
import type { RemovalResultDto } from '@tienda3d/shared';
import { notFoundIfMissing } from '@/common/prisma/prisma-errors';
import { PrismaService } from '@/common/prisma/prisma.service';
import { dec, decOrNull } from '@/common/utils/decimal';
import { auditChanges, type AuditSnapshot } from '../audit/audit-changes';
import { AuditService } from '../audit/audit.service';

export interface ChannelDto {
  id: string;
  name: string;
  slug: string;
  icon: string | null;
  isActive: boolean;
  isSystem: boolean;
  kind: ChannelKind;
  sortOrder: number;
  commissionPct: number;
  withInvoiceDefault: boolean;
  taxMode: TaxMode;
  unifiedRegimePct: number | null;
  iibbPct: number | null;
  appliesIva: boolean;
  defaultInvoiceType: InvoiceType;
  retentionIvaPct: number | null;
  retentionIibbPct: number | null;
  retentionIncomePct: number | null;
  notes: string | null;
}

export interface ChannelInput {
  name: string;
  slug: string;
  icon?: string | null;
  isActive?: boolean;
  sortOrder?: number;
  kind: ChannelKind;
  commissionPct: number;
  withInvoiceDefault?: boolean;
  taxMode: TaxMode;
  unifiedRegimePct?: number | null;
  iibbPct?: number | null;
  appliesIva?: boolean;
  defaultInvoiceType?: InvoiceType;
  retentionIvaPct?: number | null;
  retentionIibbPct?: number | null;
  retentionIncomePct?: number | null;
  notes?: string | null;
}

/** Un canal en la auditoría (F27·8): su configuración, con la comisión y los impuestos. */
function channelAuditSnapshot({ id: _id, ...channel }: ChannelDto): AuditSnapshot {
  return channel;
}

/**
 * Cada alta, edición (la comisión, los impuestos, activarlo o no) y borrado de
 * un canal queda en la auditoría con quién lo hizo y el antes y el después
 * (F27·8, D39).
 */
@Injectable()
export class ChannelsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(): Promise<ChannelDto[]> {
    const channels = await this.prisma.channel.findMany({
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
    return channels.map((c) => this.toDto(c));
  }

  /**
   * Counts that quantify the blast radius of disabling a channel: how many
   * products have it enabled (their pricing block disappears) and how many
   * quotes already reference it (they won't break, but the channel won't
   * be selectable for new ones).
   */
  async impact(id: string): Promise<{
    productsEnabled: number;
    quotesUsing: number;
    sampleProductNames: string[];
  }> {
    const channel = await this.prisma.channel.findUnique({ where: { id } });
    if (!channel) throw new NotFoundException('Canal inexistente');

    const [productsEnabled, quotesUsing, sample] = await Promise.all([
      this.prisma.productChannel.count({ where: { channelId: id, isEnabled: true } }),
      this.prisma.quote.count({ where: { channelId: id } }),
      this.prisma.productChannel.findMany({
        where: { channelId: id, isEnabled: true },
        include: { product: { select: { name: true } } },
        take: 5,
        orderBy: { product: { name: 'asc' } },
      }),
    ]);
    return {
      productsEnabled,
      quotesUsing,
      sampleProductNames: sample.map((s) => s.product.name),
    };
  }

  async create(input: ChannelInput, actorId: string): Promise<ChannelDto> {
    const slugTaken = await this.prisma.channel.findUnique({ where: { slug: input.slug } });
    if (slugTaken) throw new ConflictException('Slug ya registrado');
    const created = this.toDto(
      await this.prisma.channel.create({
        data: this.toPrismaCreate(input),
      }),
    );
    await this.audit.record({
      actorId,
      entity: 'Channel',
      entityId: created.id,
      action: 'create',
      after: channelAuditSnapshot(created),
    });
    return created;
  }

  async update(id: string, input: Partial<ChannelInput>, actorId: string): Promise<ChannelDto> {
    const existing = await this.prisma.channel.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Canal inexistente');
    if (input.slug && input.slug !== existing.slug) {
      const conflict = await this.prisma.channel.findUnique({ where: { slug: input.slug } });
      if (conflict) throw new ConflictException('Slug ya registrado');
    }
    if (existing.isSystem && input.kind && input.kind !== existing.kind) {
      throw new BadRequestException('No se puede cambiar el tipo de un canal del sistema');
    }
    if (existing.isSystem && input.slug && input.slug !== existing.slug) {
      throw new BadRequestException('No se puede cambiar el slug de un canal del sistema');
    }
    const updated = this.toDto(
      await this.prisma.channel.update({
        where: { id },
        data: input as Prisma.ChannelUpdateInput,
      }),
    );
    const changes = auditChanges(
      channelAuditSnapshot(this.toDto(existing)),
      channelAuditSnapshot(updated),
      ['name'],
    );
    if (changes) {
      await this.audit.record({
        actorId,
        entity: 'Channel',
        entityId: id,
        action: 'update',
        ...changes,
      });
    }
    return updated;
  }

  /** Con cotizaciones no se borra: queda inactivo y lo dice (F27·4). */
  async remove(id: string, actorId: string): Promise<RemovalResultDto> {
    const channel = await this.prisma.channel.findUnique({ where: { id } });
    if (!channel) throw new NotFoundException('Canal inexistente');
    if (channel.isSystem) {
      throw new BadRequestException(
        'Los canales del sistema no se pueden eliminar. Desactivalos si querés ocultarlos.',
      );
    }
    const used = await this.prisma.quote.count({ where: { channelId: id } });
    if (used > 0) {
      await this.prisma.channel.update({ where: { id }, data: { isActive: false } });
      await this.audit.record({
        actorId,
        entity: 'Channel',
        entityId: id,
        action: 'deactivate',
        before: { name: channel.name, isActive: channel.isActive },
        after: { name: channel.name, isActive: false },
      });
      return { outcome: 'deactivated' };
    }
    // Solo "no existe" es 404: otro error sale con su motivo (F27·14).
    await this.prisma.channel
      .delete({ where: { id } })
      .catch(notFoundIfMissing('Canal inexistente'));
    await this.audit.record({
      actorId,
      entity: 'Channel',
      entityId: id,
      action: 'delete',
      before: channelAuditSnapshot(this.toDto(channel)),
      after: null,
    });
    return { outcome: 'deleted' };
  }

  private toPrismaCreate(input: ChannelInput): Prisma.ChannelCreateInput {
    return {
      name: input.name,
      slug: input.slug,
      icon: input.icon ?? null,
      isActive: input.isActive ?? true,
      isSystem: false, // user-created channels are never system
      kind: input.kind,
      sortOrder: input.sortOrder ?? 0,
      commissionPct: input.commissionPct,
      withInvoiceDefault: input.withInvoiceDefault ?? false,
      taxMode: input.taxMode,
      unifiedRegimePct: input.unifiedRegimePct ?? null,
      iibbPct: input.iibbPct ?? null,
      appliesIva: input.appliesIva ?? false,
      defaultInvoiceType: input.defaultInvoiceType ?? InvoiceType.X,
      retentionIvaPct: input.retentionIvaPct ?? null,
      retentionIibbPct: input.retentionIibbPct ?? null,
      retentionIncomePct: input.retentionIncomePct ?? null,
      notes: input.notes ?? null,
    };
  }

  private toDto(c: {
    id: string;
    name: string;
    slug: string;
    icon: string | null;
    isActive: boolean;
    isSystem: boolean;
    kind: ChannelKind;
    sortOrder: number;
    commissionPct: Prisma.Decimal;
    withInvoiceDefault: boolean;
    taxMode: TaxMode;
    unifiedRegimePct: Prisma.Decimal | null;
    iibbPct: Prisma.Decimal | null;
    appliesIva: boolean;
    defaultInvoiceType: InvoiceType;
    retentionIvaPct: Prisma.Decimal | null;
    retentionIibbPct: Prisma.Decimal | null;
    retentionIncomePct: Prisma.Decimal | null;
    notes: string | null;
  }): ChannelDto {
    return {
      id: c.id,
      name: c.name,
      slug: c.slug,
      icon: c.icon,
      isActive: c.isActive,
      isSystem: c.isSystem,
      kind: c.kind,
      sortOrder: c.sortOrder,
      commissionPct: dec(c.commissionPct),
      withInvoiceDefault: c.withInvoiceDefault,
      taxMode: c.taxMode,
      unifiedRegimePct: decOrNull(c.unifiedRegimePct),
      iibbPct: decOrNull(c.iibbPct),
      appliesIva: c.appliesIva,
      defaultInvoiceType: c.defaultInvoiceType,
      retentionIvaPct: decOrNull(c.retentionIvaPct),
      retentionIibbPct: decOrNull(c.retentionIibbPct),
      retentionIncomePct: decOrNull(c.retentionIncomePct),
      notes: c.notes,
    };
  }
}
