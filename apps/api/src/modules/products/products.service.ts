import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ChannelKind, Prisma } from '@prisma/client';
import { PrismaService } from '@/common/prisma/prisma.service';
import { dec, decOrNull } from '@/common/utils/decimal';
import { auditChanges, type AuditSnapshot } from '../audit/audit-changes';
import { AuditService } from '../audit/audit.service';

/**
 * Las notas internas de un producto las ven y las editan solo los usuarios
 * administrativos (`parameter:write`), también en la auditoría.
 */
export const PRODUCT_NOTES_PERMISSION = 'parameter:write';

export interface ProductPieceDto {
  id: string;
  name: string;
  grams: number;
  printMinutes: number;
  defaultFilamentId: string | null;
  defaultFilamentName: string | null;
  defaultFilamentColorHex: string | null;
  sortOrder: number;
}

export interface ProductMaterialDto {
  id: string;
  materialId: string;
  materialName: string;
  unit: string;
  quantity: number;
}

export interface ProductChannelDto {
  channelId: string;
  channelName: string;
  channelSlug: string;
  channelKind: ChannelKind;
  isEnabled: boolean;
  /** Required for MARKETPLACE; ignored for DIRECT_SALE/CASH (rules are global). */
  commissionPct: number | null;
  notes: string | null;
}

export interface ProductDto {
  id: string;
  name: string;
  sku: string | null;
  description: string | null;
  /**
   * Notas internas — SOLO se incluyen si el usuario es administrativo (permiso
   * `parameter:write`). Ausente/omitido para el resto. Nunca va al cliente.
   */
  notes?: string | null;
  imageUrl: string | null;
  isActive: boolean;
  marketingMonthly: number;
  estimatedUnitsMonth: number;
  assemblyMinutes: number;
  managementMinutes: number;
  /** Operational metadata: which printer manufactures this product. */
  machineId: string | null;
  machineName: string | null;
  /**
   * Categoría del producto. Obligatoria — los productos sin categoría real
   * caen al seed `cat_unsorted` ("Sin clasificar") creado por la migración.
   */
  categoryId: string;
  categoryName: string;
  /** Si la categoría es subcategoría, el id de su padre. */
  categoryParentId: string | null;
  pieces: ProductPieceDto[];
  materials: ProductMaterialDto[];
  channels: ProductChannelDto[];
  totalGrams: number;
  totalPrintMinutes: number;
}

export interface ProductSummaryDto {
  id: string;
  name: string;
  sku: string | null;
  isActive: boolean;
  imageUrl: string | null;
  pieceCount: number;
  materialCount: number;
  totalGrams: number;
  totalPrintMinutes: number;
  machineId: string | null;
  machineName: string | null;
  categoryId: string;
  categoryName: string;
}

interface PieceInput {
  id?: string;
  name: string;
  grams: number;
  printMinutes: number;
  defaultFilamentId: string | null;
  sortOrder?: number;
}
interface MaterialLineInput {
  materialId: string;
  quantity: number;
}
export interface ProductChannelInput {
  channelId: string;
  isEnabled: boolean;
  /** Only used for MARKETPLACE channels; ignored elsewhere. */
  commissionPct?: number | null;
  notes?: string | null;
}
export interface ProductInput {
  name: string;
  description?: string | null;
  /**
   * Notas internas (admin). En `update`, `undefined` = no tocar (preserva las
   * existentes); `null`/string = setear. El controller lo fuerza a `undefined`
   * si el usuario no es administrativo.
   */
  notes?: string | null;
  imageUrl?: string | null;
  isActive?: boolean;
  marketingMonthly: number;
  estimatedUnitsMonth: number;
  assemblyMinutes: number;
  managementMinutes: number;
  machineId: string | null;
  /** Categoría obligatoria — el markup viene 100% de la categoría/subcategoría. */
  categoryId: string;
  pieces: PieceInput[];
  materials: MaterialLineInput[];
  channels?: ProductChannelInput[];
}

const byName = <T>(items: T[], name: (item: T) => string) =>
  [...items].sort((a, b) => name(a).localeCompare(name(b)));

/**
 * Un producto en la auditoría (F27·8): su ficha, con las notas internas (que la
 * pantalla muestra solo con `parameter:write`), sus piezas, sus insumos y sus
 * canales. Los insumos y los canales van por nombre, así releerlos en otro orden
 * no parece un cambio.
 */
function productAuditSnapshot(p: ProductDto): AuditSnapshot {
  return {
    name: p.name,
    sku: p.sku,
    description: p.description,
    notes: p.notes ?? null,
    imageUrl: p.imageUrl,
    isActive: p.isActive,
    category: p.categoryName,
    machine: p.machineName,
    marketingMonthly: p.marketingMonthly,
    estimatedUnitsMonth: p.estimatedUnitsMonth,
    assemblyMinutes: p.assemblyMinutes,
    managementMinutes: p.managementMinutes,
    pieces: p.pieces.map((piece) => ({
      name: piece.name,
      grams: piece.grams,
      printMinutes: piece.printMinutes,
      filament: piece.defaultFilamentName,
    })),
    materials: byName(p.materials, (m) => m.materialName).map((m) => ({
      material: m.materialName,
      quantity: m.quantity,
    })),
    channels: byName(p.channels, (c) => c.channelName).map((c) => ({
      channel: c.channelName,
      isEnabled: c.isEnabled,
      commissionPct: c.commissionPct,
      notes: c.notes,
    })),
  };
}

/** El producto sin las notas internas, para quien no las ve. */
function withoutNotes({ notes: _notes, ...product }: ProductDto): ProductDto {
  return product;
}

/**
 * Cada alta, edición (piezas incluidas), archivo, reactivación y borrado de un
 * producto queda en la auditoría con quién lo hizo y el antes y el después
 * (F27·8, D39).
 */
@Injectable()
export class ProductsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(): Promise<ProductSummaryDto[]> {
    const products = await this.prisma.product.findMany({
      orderBy: { name: 'asc' },
      include: {
        pieces: true,
        materials: true,
        machine: { select: { name: true } },
        category: { select: { name: true, parentId: true } },
      },
    });
    return products.map((p) => ({
      id: p.id,
      name: p.name,
      sku: p.sku,
      isActive: p.isActive,
      imageUrl: p.imageUrl,
      pieceCount: p.pieces.length,
      materialCount: p.materials.length,
      totalGrams: p.pieces.reduce((acc, piece) => acc + dec(piece.grams), 0),
      totalPrintMinutes: p.pieces.reduce((acc, piece) => acc + dec(piece.printMinutes), 0),
      machineId: p.machineId,
      machineName: p.machine?.name ?? null,
      categoryId: p.categoryId,
      categoryName: p.category.name,
    }));
  }

  async get(id: string, includeNotes = false): Promise<ProductDto> {
    const p = await this.prisma.product.findUnique({
      where: { id },
      include: {
        pieces: {
          orderBy: { sortOrder: 'asc' },
          include: { defaultFilament: true },
        },
        materials: { include: { material: true } },
        channels: { include: { channel: true } },
        machine: { select: { name: true } },
        category: { select: { name: true, parentId: true } },
      },
    });
    if (!p) throw new NotFoundException('Producto inexistente');
    return this.toDto(p, includeNotes);
  }

  async create(input: ProductInput, actorId: string, includeNotes = false): Promise<ProductDto> {
    if (!input.machineId) {
      throw new BadRequestException(
        'Asigná la máquina (impresora) en la que se fabrica este producto.',
      );
    }
    await this.assertMachineExists(input.machineId);
    await this.assertCategoryExists(input.categoryId);
    if (input.pieces.length === 0 && input.materials.length === 0) {
      throw new BadRequestException(
        'El producto debe tener al menos una pieza impresa o un insumo',
      );
    }
    const channels = await this.resolveChannels(input.channels);
    await this.validateChannels(channels);

    // SKU auto-generado. La secuencia Postgres es atómica: dos creaciones
    // simultáneas reciben números distintos sin colisión.
    const sku = await this.generateNextSku();

    const product = await this.prisma.product.create({
      data: {
        name: input.name,
        sku,
        description: input.description ?? null,
        notes: input.notes ?? null,
        imageUrl: input.imageUrl ?? null,
        isActive: input.isActive ?? true,
        marketingMonthly: input.marketingMonthly,
        estimatedUnitsMonth: input.estimatedUnitsMonth,
        assemblyMinutes: input.assemblyMinutes,
        managementMinutes: input.managementMinutes,
        machineId: input.machineId,
        categoryId: input.categoryId,
        pieces: {
          create: input.pieces.map((piece, idx) => ({
            name: piece.name,
            grams: piece.grams,
            printMinutes: piece.printMinutes,
            defaultFilamentId: piece.defaultFilamentId,
            sortOrder: piece.sortOrder ?? idx,
          })),
        },
        materials: {
          create: input.materials.map((m) => ({
            materialId: m.materialId,
            quantity: m.quantity,
          })),
        },
        channels: {
          create: channels.map((c) => ({
            channelId: c.channelId,
            isEnabled: c.isEnabled,
            commissionPct: c.commissionPct ?? null,
            notes: c.notes ?? null,
          })),
        },
      },
    });
    const created = await this.get(product.id, true);
    await this.audit.record({
      actorId,
      entity: 'Product',
      entityId: product.id,
      action: 'create',
      after: productAuditSnapshot(created),
    });
    // El creador (si es admin) recibe las notas de vuelta; si no, quedan null.
    return includeNotes ? created : withoutNotes(created);
  }

  /**
   * Reemplaza la ficha del producto, pero lo que el payload no trae se conserva:
   * `isActive` omitido no reactiva un producto archivado y `channels` omitido
   * no toca sus canales (antes se re-habilitaban Directa y Efectivo, y la
   * tienda online publicaría un canal que se quiso apagar).
   */
  async update(
    id: string,
    input: ProductInput,
    actorId: string,
    includeNotes = false,
  ): Promise<ProductDto> {
    // Con las notas: la auditoría guarda el producto entero.
    const exists = await this.get(id, true);
    // El SKU es inmutable: se asigna al crear y nunca cambia (incluso si el
    // usuario lo mandara en el payload, lo ignoramos).

    if (!input.machineId) {
      throw new BadRequestException(
        'Asigná la máquina (impresora) en la que se fabrica este producto.',
      );
    }
    if (input.machineId !== exists.machineId) {
      await this.assertMachineExists(input.machineId);
    }
    if (input.categoryId !== exists.categoryId) {
      await this.assertCategoryExists(input.categoryId);
    }
    if (input.pieces.length === 0 && input.materials.length === 0) {
      throw new BadRequestException(
        'El producto debe tener al menos una pieza impresa o un insumo',
      );
    }
    const channelsToPersist = input.channels ?? [];
    await this.validateChannels(channelsToPersist);

    await this.prisma.$transaction(async (tx) => {
      await tx.product.update({
        where: { id },
        data: {
          name: input.name,
          // sku no se incluye: es inmutable, vive desde la creación.
          description: input.description ?? null,
          // notes: undefined = no tocar (preserva). El controller lo fuerza a
          // undefined para usuarios no administrativos.
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
          imageUrl: input.imageUrl ?? null,
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
          marketingMonthly: input.marketingMonthly,
          estimatedUnitsMonth: input.estimatedUnitsMonth,
          assemblyMinutes: input.assemblyMinutes,
          managementMinutes: input.managementMinutes,
          machineId: input.machineId,
          categoryId: input.categoryId,
        },
      });
      // Las piezas conservan su id: se actualizan las que vienen con un id de
      // este producto, se crean las nuevas y se borran solo las quitadas. Los
      // colores de la tienda online y las órdenes de producción
      // (`filamentOverrides`) referencian piezas por id. Un id de otra pieza
      // (de otro producto) se trata como pieza nueva.
      const current = await tx.productPiece.findMany({
        where: { productId: id },
        select: { id: true },
      });
      const currentIds = new Set(current.map((piece) => piece.id));
      const keptIds = input.pieces
        .map((piece) => piece.id)
        .filter((pieceId): pieceId is string => !!pieceId && currentIds.has(pieceId));
      await tx.productPiece.deleteMany({ where: { productId: id, id: { notIn: keptIds } } });
      for (const [idx, piece] of input.pieces.entries()) {
        const data = {
          name: piece.name,
          grams: piece.grams,
          printMinutes: piece.printMinutes,
          defaultFilamentId: piece.defaultFilamentId,
          sortOrder: piece.sortOrder ?? idx,
        };
        if (piece.id && keptIds.includes(piece.id)) {
          await tx.productPiece.update({ where: { id: piece.id }, data });
        } else {
          await tx.productPiece.create({ data: { ...data, productId: id } });
        }
      }
      await tx.productMaterial.deleteMany({ where: { productId: id } });
      if (input.materials.length) {
        await tx.productMaterial.createMany({
          data: input.materials.map((m) => ({
            productId: id,
            materialId: m.materialId,
            quantity: m.quantity,
          })),
        });
      }

      // Reconcile channels: upsert each, drop tiers for newly-disabled channels.
      for (const c of channelsToPersist) {
        await tx.productChannel.upsert({
          where: { productId_channelId: { productId: id, channelId: c.channelId } },
          create: {
            productId: id,
            channelId: c.channelId,
            isEnabled: c.isEnabled,
            commissionPct: c.commissionPct ?? null,
            notes: c.notes ?? null,
          },
          update: {
            isEnabled: c.isEnabled,
            commissionPct: c.commissionPct ?? null,
            notes: c.notes ?? null,
          },
        });
      }
    });
    const updated = await this.get(id, true);
    const changes = auditChanges(productAuditSnapshot(exists), productAuditSnapshot(updated), [
      'name',
    ]);
    if (changes) {
      await this.audit.record({
        actorId,
        entity: 'Product',
        entityId: id,
        action: 'update',
        ...changes,
      });
    }
    return includeNotes ? updated : withoutNotes(updated);
  }

  /**
   * Reactiva (o archiva) un producto sin tocar su ficha (F26·5). Es el camino
   * inverso de `remove`, que a uno con historia solo lo archiva: su publicación
   * en la tienda sigue como estaba y sus variantes vuelven solas, porque las
   * vistas del sitio miran si el producto está activo. El aviso al sitio lo
   * manda el recálculo de precios (`@AffectsPrices` en el controller).
   */
  async setActive(
    id: string,
    isActive: boolean,
    actorId: string,
    includeNotes = false,
  ): Promise<ProductDto> {
    const exists = await this.prisma.product.findUnique({
      where: { id },
      select: { id: true, name: true, isActive: true },
    });
    if (!exists) throw new NotFoundException('Producto inexistente');
    await this.prisma.product.update({ where: { id }, data: { isActive } });
    if (exists.isActive !== isActive) {
      await this.audit.record({
        actorId,
        entity: 'Product',
        entityId: id,
        action: isActive ? 'reactivate' : 'deactivate',
        before: { name: exists.name, isActive: exists.isActive },
        after: { name: exists.name, isActive },
      });
    }
    return this.get(id, includeNotes);
  }

  /** Con cotizaciones u órdenes de producción no se borra: queda archivado. */
  async remove(id: string, actorId: string): Promise<void> {
    const product = await this.get(id, true);
    const usedInQuotes = await this.prisma.quoteItem.count({ where: { productId: id } });
    const usedInProduction = await this.prisma.productionOrder.count({
      where: { productId: id },
    });
    if (usedInQuotes > 0 || usedInProduction > 0) {
      await this.prisma.product.update({ where: { id }, data: { isActive: false } });
      await this.audit.record({
        actorId,
        entity: 'Product',
        entityId: id,
        action: 'deactivate',
        before: { name: product.name, isActive: product.isActive },
        after: { name: product.name, isActive: false },
      });
      return;
    }
    await this.prisma.product.delete({ where: { id } }).catch(() => {
      throw new NotFoundException('Producto inexistente');
    });
    await this.audit.record({
      actorId,
      entity: 'Product',
      entityId: id,
      action: 'delete',
      before: productAuditSnapshot(product),
      after: null,
    });
  }

  // ----- internals -----

  /**
   * Resolve channel inputs, defaulting to enabling all system channels (Directa,
   * Efectivo) when the caller doesn't send any. MELI is opt-in so it never gets
   * auto-enabled — the caller has to ask for it explicitly (and provide the
   * commission, validated below).
   */
  private async resolveChannels(
    requested: ProductChannelInput[] | undefined,
  ): Promise<ProductChannelInput[]> {
    if (requested && requested.length > 0) return requested;

    const defaults = await this.prisma.channel.findMany({
      where: {
        isActive: true,
        isSystem: true,
        kind: { in: [ChannelKind.DIRECT_SALE, ChannelKind.CASH] },
      },
      select: { id: true },
    });
    return defaults.map((c) => ({ channelId: c.id, isEnabled: true }));
  }

  private async validateChannels(channels: ProductChannelInput[]): Promise<void> {
    if (channels.length === 0) return;
    const channelIds = channels.map((c) => c.channelId);
    const channelsDb = await this.prisma.channel.findMany({
      where: { id: { in: channelIds } },
    });
    const byId = new Map(channelsDb.map((c) => [c.id, c]));

    for (const c of channels) {
      const ch = byId.get(c.channelId);
      if (!ch) throw new BadRequestException(`Canal ${c.channelId} inexistente`);
      if (c.isEnabled && ch.kind === ChannelKind.MARKETPLACE && c.commissionPct == null) {
        throw new BadRequestException(
          `${ch.name} requiere cargar la comisión por producto antes de habilitarlo.`,
        );
      }
    }
  }

  /**
   * Genera el próximo SKU disponible usando la secuencia Postgres
   * `product_sku_seq`. La secuencia es atómica: dos creaciones concurrentes
   * reciben números distintos sin race condition.
   *
   * Formato: PTK-PROD-NNNNNN (PTK-PROD-000001, PTK-PROD-000002, ...).
   * Las variantes futuras agregan -V01, -V02, ... al final.
   */
  private async generateNextSku(): Promise<string> {
    const rows = await this.prisma.$queryRaw<Array<{ next: bigint }>>`
      SELECT nextval('product_sku_seq') AS next
    `;
    const n = rows[0]?.next ?? BigInt(1);
    return `PTK-PROD-${n.toString().padStart(6, '0')}`;
  }

  private async assertMachineExists(machineId: string): Promise<void> {
    const machine = await this.prisma.machine.findUnique({ where: { id: machineId } });
    if (!machine) throw new BadRequestException('Máquina inexistente');
  }

  private async assertCategoryExists(categoryId: string): Promise<void> {
    const category = await this.prisma.category.findUnique({ where: { id: categoryId } });
    if (!category) throw new BadRequestException('Categoría inexistente');
  }

  private toDto(
    p: Prisma.ProductGetPayload<{
      include: {
        pieces: { include: { defaultFilament: true } };
        materials: { include: { material: true } };
        channels: { include: { channel: true } };
        machine: { select: { name: true } };
        category: { select: { name: true; parentId: true } };
      };
    }>,
    includeNotes = false,
  ): ProductDto {
    return {
      id: p.id,
      name: p.name,
      sku: p.sku,
      description: p.description,
      // Notas internas: solo para usuarios administrativos (gate en el controller).
      ...(includeNotes ? { notes: p.notes } : {}),
      imageUrl: p.imageUrl,
      isActive: p.isActive,
      marketingMonthly: dec(p.marketingMonthly),
      estimatedUnitsMonth: dec(p.estimatedUnitsMonth),
      assemblyMinutes: dec(p.assemblyMinutes),
      managementMinutes: dec(p.managementMinutes),
      machineId: p.machineId,
      machineName: p.machine?.name ?? null,
      categoryId: p.categoryId,
      categoryName: p.category.name,
      categoryParentId: p.category.parentId,
      pieces: p.pieces.map((piece) => ({
        id: piece.id,
        name: piece.name,
        grams: dec(piece.grams),
        printMinutes: dec(piece.printMinutes),
        defaultFilamentId: piece.defaultFilamentId,
        defaultFilamentName: piece.defaultFilament?.name ?? null,
        defaultFilamentColorHex: piece.defaultFilament?.colorHex ?? null,
        sortOrder: piece.sortOrder,
      })),
      materials: p.materials.map((m) => ({
        id: m.id,
        materialId: m.materialId,
        materialName: m.material.name,
        unit: m.material.unit,
        quantity: dec(m.quantity),
      })),
      channels: p.channels.map((pc) => ({
        channelId: pc.channelId,
        channelName: pc.channel.name,
        channelSlug: pc.channel.slug,
        channelKind: pc.channel.kind,
        isEnabled: pc.isEnabled,
        commissionPct: decOrNull(pc.commissionPct),
        notes: pc.notes,
      })),
      totalGrams: p.pieces.reduce((acc, piece) => acc + dec(piece.grams), 0),
      totalPrintMinutes: p.pieces.reduce((acc, piece) => acc + dec(piece.printMinutes), 0),
    };
  }
}
