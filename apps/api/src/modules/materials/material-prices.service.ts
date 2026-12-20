import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { SupplierMaterial } from '@prisma/client';
import { PrismaService } from '@/common/prisma/prisma.service';
import { dec, decOrNull } from '@/common/utils/decimal';
import type { AuditSnapshot } from '../audit/audit-changes';
import { AuditService } from '../audit/audit.service';

export interface PriceEntry {
  id: string;
  supplierId: string;
  supplierName: string;
  price: number;
  packSize: number | null;
  packPrice: number | null;
  currency: string;
  link: string | null;
  leadTimeDays: number | null;
  isCurrent: boolean;
  registeredAt: Date;
  notes: string | null;
}

export interface PriceInput {
  supplierId: string;
  /** Per-unit price. Required unless packSize + packPrice are provided (then derived). */
  price?: number;
  /** When provided alongside packPrice, derives the per-unit price. */
  packSize?: number | null;
  packPrice?: number | null;
  currency?: string;
  link?: string | null;
  leadTimeDays?: number | null;
  notes?: string | null;
  setCurrent?: boolean;
}

/** Lo que trae un precio para la auditoría: la fila, con los nombres del insumo y del proveedor. */
type PriceRow = SupplierMaterial & {
  material: { name: string };
  supplier: { name: string };
};

const WITH_NAMES = {
  material: { select: { name: true } },
  supplier: { select: { name: true } },
} as const;

/**
 * Un precio de un insumo en la auditoría (F27·8), con de qué insumo y de qué
 * proveedor es. Es todo costo: en la pantalla lo ve solo quien tiene "Ver
 * costos y márgenes" (F25·8, `auditLogForViewer`).
 */
function priceAuditSnapshot(p: PriceRow): AuditSnapshot {
  return {
    material: p.material.name,
    supplier: p.supplier.name,
    price: dec(p.price),
    packSize: decOrNull(p.packSize),
    packPrice: decOrNull(p.packPrice),
    currency: p.currency,
    link: p.link,
    leadTimeDays: p.leadTimeDays,
    notes: p.notes,
    isCurrent: p.isCurrent,
  };
}

/**
 * Cada precio que se carga, se marca vigente o se borra queda en la auditoría
 * con quién lo hizo (F27·8, D39).
 */
@Injectable()
export class MaterialPricesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** El precio vigente de un insumo, para el "antes" de cambiarlo. */
  private currentPrice(materialId: string): Promise<PriceRow | null> {
    return this.prisma.supplierMaterial.findFirst({
      where: { materialId, isCurrent: true },
      include: WITH_NAMES,
    });
  }

  async list(materialId: string): Promise<PriceEntry[]> {
    const prices = await this.prisma.supplierMaterial.findMany({
      where: { materialId },
      orderBy: [{ isCurrent: 'desc' }, { registeredAt: 'desc' }],
      include: { supplier: { select: { name: true } } },
    });
    return prices.map((p) => ({
      id: p.id,
      supplierId: p.supplierId,
      supplierName: p.supplier.name,
      price: dec(p.price),
      packSize: decOrNull(p.packSize),
      packPrice: decOrNull(p.packPrice),
      currency: p.currency,
      link: p.link,
      leadTimeDays: p.leadTimeDays,
      isCurrent: p.isCurrent,
      registeredAt: p.registeredAt,
      notes: p.notes,
    }));
  }

  async create(materialId: string, input: PriceInput, actorId: string): Promise<PriceEntry> {
    const material = await this.prisma.material.findUnique({ where: { id: materialId } });
    if (!material) throw new NotFoundException('Insumo inexistente');
    const supplier = await this.prisma.supplier.findUnique({ where: { id: input.supplierId } });
    if (!supplier) throw new NotFoundException('Proveedor inexistente');

    const { unitPrice, packSize, packPrice } = this.resolvePrice(input);

    const setCurrent = input.setCurrent ?? false;
    const replaced = setCurrent ? await this.currentPrice(materialId) : null;
    const created = await this.prisma.$transaction(async (tx) => {
      if (setCurrent) {
        await tx.supplierMaterial.updateMany({
          where: { materialId, isCurrent: true },
          data: { isCurrent: false },
        });
      }
      return tx.supplierMaterial.create({
        data: {
          materialId,
          supplierId: input.supplierId,
          price: unitPrice,
          packSize,
          packPrice,
          currency: input.currency ?? 'ARS',
          link: input.link ?? null,
          leadTimeDays: input.leadTimeDays ?? null,
          notes: input.notes ?? null,
          isCurrent: setCurrent,
        },
        include: WITH_NAMES,
      });
    });
    // Si pasó a ser el vigente, el "antes" es el que lo era.
    await this.audit.record({
      actorId,
      entity: 'SupplierMaterial',
      entityId: created.id,
      action: 'create',
      before: replaced ? priceAuditSnapshot(replaced) : null,
      after: priceAuditSnapshot(created),
    });
    return {
      id: created.id,
      supplierId: created.supplierId,
      supplierName: created.supplier.name,
      price: dec(created.price),
      packSize: decOrNull(created.packSize),
      packPrice: decOrNull(created.packPrice),
      currency: created.currency,
      link: created.link,
      leadTimeDays: created.leadTimeDays,
      isCurrent: created.isCurrent,
      registeredAt: created.registeredAt,
      notes: created.notes,
    };
  }

  /**
   * Resolve the per-unit price from either:
   *   (a) a direct `price` (legacy mode), or
   *   (b) packSize + packPrice (we compute price = packPrice / packSize).
   * Both modes can't coexist in the same request.
   */
  private resolvePrice(input: PriceInput): {
    unitPrice: number;
    packSize: number | null;
    packPrice: number | null;
  } {
    const hasPack = input.packSize != null && input.packPrice != null;
    const hasDirect = input.price != null;

    if (hasPack) {
      const size = Number(input.packSize);
      const total = Number(input.packPrice);
      if (!Number.isFinite(size) || size <= 0) {
        throw new BadRequestException('La cantidad por paquete debe ser mayor a 0');
      }
      if (!Number.isFinite(total) || total <= 0) {
        throw new BadRequestException('El precio del paquete debe ser mayor a 0');
      }
      return { unitPrice: total / size, packSize: size, packPrice: total };
    }
    if (hasDirect) {
      const price = Number(input.price);
      if (!Number.isFinite(price) || price <= 0) {
        throw new BadRequestException('El precio debe ser mayor a 0');
      }
      return { unitPrice: price, packSize: null, packPrice: null };
    }
    throw new BadRequestException('Cargá un precio: por unidad, o cantidad + precio del paquete.');
  }

  async setCurrent(materialId: string, priceId: string, actorId: string): Promise<PriceEntry[]> {
    const price = await this.prisma.supplierMaterial.findUnique({
      where: { id: priceId },
      include: WITH_NAMES,
    });
    if (!price || price.materialId !== materialId) {
      throw new NotFoundException('Precio inexistente');
    }
    const previous = await this.currentPrice(materialId);
    await this.prisma.$transaction([
      this.prisma.supplierMaterial.updateMany({
        where: { materialId, isCurrent: true },
        data: { isCurrent: false },
      }),
      this.prisma.supplierMaterial.update({
        where: { id: priceId },
        data: { isCurrent: true },
      }),
    ]);
    // El "antes" es el que era vigente; el "después", este.
    if (previous?.id !== priceId) {
      await this.audit.record({
        actorId,
        entity: 'SupplierMaterial',
        entityId: priceId,
        action: 'set-current',
        before: previous ? priceAuditSnapshot(previous) : null,
        after: priceAuditSnapshot({ ...price, isCurrent: true }),
      });
    }
    return this.list(materialId);
  }

  async remove(materialId: string, priceId: string, actorId: string): Promise<void> {
    const price = await this.prisma.supplierMaterial.findUnique({
      where: { id: priceId },
      include: WITH_NAMES,
    });
    if (!price || price.materialId !== materialId) {
      throw new NotFoundException('Precio inexistente');
    }
    await this.prisma.supplierMaterial.delete({ where: { id: priceId } });
    await this.audit.record({
      actorId,
      entity: 'SupplierMaterial',
      entityId: priceId,
      action: 'delete',
      before: priceAuditSnapshot(price),
      after: null,
    });
  }
}
