import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Material, MaterialType, MaterialUnit, Prisma, StockMovementType } from '@prisma/client';
import type { RemovalResultDto } from '@tienda3d/shared';
import {
  nameTaken,
  nameTakenIfRace,
  nameTakenMessage,
  normalizedName,
  type NameHolder,
} from '@/common/prisma/name-taken';
import { notFoundIfMissing } from '@/common/prisma/prisma-errors';
import { PrismaService } from '@/common/prisma/prisma.service';
import { dec, decOrNull } from '@/common/utils/decimal';
import { auditChanges, type AuditSnapshot } from '../audit/audit-changes';
import { AuditService } from '../audit/audit.service';

export interface MaterialDto {
  id: string;
  name: string;
  sku: string | null;
  type: MaterialType;
  unit: MaterialUnit;
  parentId: string | null;
  brand: string | null;
  color: string | null;
  colorHex: string | null;
  densityGCm3: number | null;
  wastePct: number;
  /** % de reabastecimiento aplicado sobre el costo bruto del insumo. */
  replenishmentMarkupPct: number;
  currentStock: number;
  minStock: number;
  lowStockAlert: boolean;
  notes: string | null;
  imageUrl: string | null;
  isActive: boolean;
  currentPrice: {
    id: string;
    price: number;
    packSize: number | null;
    packPrice: number | null;
    currency: string;
    supplierName: string;
  } | null;
  /** Color variants — populated for filament parents only. */
  children?: MaterialDto[];
}

export interface MaterialInput {
  name: string;
  sku?: string | null;
  type: MaterialType;
  unit: MaterialUnit;
  parentId?: string | null;
  brand?: string | null;
  color?: string | null;
  colorHex?: string | null;
  densityGCm3?: number | null;
  wastePct?: number;
  replenishmentMarkupPct?: number;
  /** Solo al darlo de alta: queda como su primer movimiento (F27·3). */
  currentStock?: number;
  minStock?: number;
  lowStockAlert?: boolean;
  notes?: string | null;
  imageUrl?: string | null;
}

/**
 * Lo que se cambia al editar un insumo: todo menos el stock, que cambia solo con
 * un movimiento (F27·3).
 */
export type MaterialUpdate = Partial<Omit<MaterialInput, 'currentStock'>> & {
  isActive?: boolean;
};

/** La nota del movimiento que deja el stock inicial de un insumo nuevo. */
export const INITIAL_STOCK_NOTE = 'Stock inicial';

/**
 * Por qué no se elimina un color (o un filamento con sus colores) que ofrece
 * una publicación de la tienda (F27·17). Antes salía el 409 genérico de la
 * base, "Operación bloqueada por una referencia existente".
 */
export function offeredByStoreMessage(isColor: boolean, publications: string[]): string {
  const what = isColor ? 'este color' : 'sus colores';
  if (publications.length === 1) {
    return `No se puede eliminar: la publicación «${publications[0]}» de la tienda ofrece ${what}.`;
  }
  const sample = publications.slice(0, 3).join(', ');
  const more = publications.length > 3 ? ` y ${publications.length - 3} más` : '';
  return `No se puede eliminar: ${publications.length} publicaciones de la tienda ofrecen ${what} (${sample}${more}).`;
}

/** Cómo se llama cada tipo de insumo en el formulario del panel. */
const MATERIAL_TYPE_LABEL: Record<MaterialType, string> = {
  FILAMENT: 'Filamento',
  SHEET: 'Hojas',
  PACKAGING: 'Packaging',
  HARDWARE: 'Hardware',
  OTHER: 'Otro',
};

/**
 * Lo que tiene que ser único en el nombre de un insumo (F27·19, D64): entre
 * los de primer nivel, dentro de cada tipo; entre los colores, dentro de su
 * filamento. `exceptId` es el que se edita.
 */
export interface MaterialNameKey {
  name: string;
  type: MaterialType;
  parentId: string | null;
  exceptId?: string;
}

/**
 * El 409 de un nombre que ya usa otro insumo del mismo tipo, u otro color del
 * mismo filamento (`parentName`), con su nombre tal como está guardado.
 */
export function materialNameTakenMessage(
  holder: NameHolder,
  type: MaterialType,
  parentName: string | null,
  action: 'create' | 'edit',
): string {
  const sentence =
    parentName !== null
      ? `El filamento «${parentName}» ya tiene un color llamado «${holder.name}»`
      : `Ya existe un insumo de tipo ${MATERIAL_TYPE_LABEL[type]} llamado «${holder.name}»`;
  return nameTakenMessage(sentence, holder, action);
}

/** Un insumo sin su costo, con sus variantes igual. */
export type MaterialWithoutCost = Omit<
  MaterialDto,
  'currentPrice' | 'replenishmentMarkupPct' | 'children'
> & { children?: MaterialWithoutCost[] };

/**
 * Lo que de un insumo carga solo quien tiene "Ver costos y márgenes" (F25·8):
 * el recargo de reabastecimiento sobre su costo. El precio vigente se carga
 * aparte, en sus precios.
 */
export const MATERIAL_COST_FIELDS = ['replenishmentMarkupPct'] as const;

/**
 * Un insumo (y sus variantes) sin el precio vigente ni el recargo de
 * reabastecimiento, para quien no tiene "Ver costos y márgenes" (F25·8, D26):
 * el stock, el mínimo y el desperdicio los sigue viendo.
 */
export function materialWithoutCost(material: MaterialDto): MaterialWithoutCost {
  const {
    currentPrice: _price,
    replenishmentMarkupPct: _replenishment,
    children,
    ...rest
  } = material;
  return children ? { ...rest, children: children.map(materialWithoutCost) } : rest;
}

/**
 * Un insumo en la auditoría (F27·8), sin su stock: el stock cambia solo con un
 * movimiento, que queda aparte (`stock-adjust`). El recargo de reabastecimiento
 * lo ve en la pantalla solo quien tiene "Ver costos y márgenes" (F25·8,
 * `auditLogForViewer`).
 */
function materialAuditSnapshot(m: Material): AuditSnapshot {
  return {
    name: m.name,
    sku: m.sku,
    type: m.type,
    unit: m.unit,
    brand: m.brand,
    color: m.color,
    colorHex: m.colorHex,
    densityGCm3: decOrNull(m.densityGCm3),
    wastePct: dec(m.wastePct),
    replenishmentMarkupPct: dec(m.replenishmentMarkupPct),
    minStock: dec(m.minStock),
    lowStockAlert: m.lowStockAlert,
    notes: m.notes,
    imageUrl: m.imageUrl,
    isActive: m.isActive,
  };
}

/**
 * Cada alta, edición, reactivación, borrado y ajuste de stock de un insumo
 * queda en la auditoría con quién lo hizo y el antes y el después (F27·8, D39).
 */
@Injectable()
export class MaterialsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(filters: { type?: MaterialType; activeOnly?: boolean }): Promise<MaterialDto[]> {
    const where: Prisma.MaterialWhereInput = { parentId: null };
    if (filters.type) where.type = filters.type;
    if (filters.activeOnly) where.isActive = true;

    const materials = await this.prisma.material.findMany({
      where,
      orderBy: [{ type: 'asc' }, { name: 'asc' }],
      include: {
        suppliers: {
          where: { isCurrent: true },
          take: 1,
          include: { supplier: { select: { name: true } } },
        },
        children: {
          where: filters.activeOnly ? { isActive: true } : undefined,
          orderBy: { name: 'asc' },
          include: {
            suppliers: {
              where: { isCurrent: true },
              take: 1,
              include: { supplier: { select: { name: true } } },
            },
          },
        },
      },
    });
    return materials.map((m) => this.toDto(m));
  }

  async get(id: string): Promise<MaterialDto> {
    const m = await this.prisma.material.findUnique({
      where: { id },
      include: {
        suppliers: {
          where: { isCurrent: true },
          take: 1,
          include: { supplier: { select: { name: true } } },
        },
        children: {
          orderBy: { name: 'asc' },
          include: {
            suppliers: {
              where: { isCurrent: true },
              take: 1,
              include: { supplier: { select: { name: true } } },
            },
          },
        },
      },
    });
    if (!m) throw new NotFoundException('Insumo inexistente');
    return this.toDto(m);
  }

  /**
   * Da de alta un insumo. El stock inicial, si viene, entra como su primer
   * movimiento (un ajuste "Stock inicial" de quien lo crea), en la misma
   * transacción: el stock de un insumo cambia solo con un movimiento (F27·3).
   */
  async create(input: MaterialInput, actorId: string): Promise<MaterialDto> {
    if (input.sku) {
      const exists = await this.prisma.material.findUnique({ where: { sku: input.sku } });
      if (exists) throw new ConflictException('SKU ya registrado');
    }

    if (input.parentId) {
      // Child: must be FILAMENT and point to an existing FILAMENT parent (top-level).
      if (input.type !== MaterialType.FILAMENT) {
        throw new BadRequestException('Solo los filamentos pueden tener padre');
      }
      const parent = await this.prisma.material.findUnique({ where: { id: input.parentId } });
      if (!parent) throw new BadRequestException('Padre inexistente');
      if (parent.type !== MaterialType.FILAMENT) {
        throw new BadRequestException('El padre debe ser un filamento');
      }
      if (parent.parentId) {
        throw new BadRequestException('No se permite jerarquía de más de un nivel');
      }
      if (!input.color) {
        throw new BadRequestException('Una variante de filamento requiere color');
      }
    } else if (input.type === MaterialType.FILAMENT) {
      // Filament parent: color must NOT be set on the parent (lives on children).
      if (input.color) {
        throw new BadRequestException(
          'El padre de filamento no lleva color. Cargalo en cada variante.',
        );
      }
    }

    // Un nombre que ya usa otro del mismo tipo, u otro color del mismo
    // filamento, no se guarda (F27·19, D64).
    const nameKey: MaterialNameKey = {
      name: input.name,
      type: input.type,
      parentId: input.parentId ?? null,
    };
    const checkName = () => this.assertNameFree(nameKey, 'create');
    await checkName();

    const initialStock = input.currentStock ?? 0;
    // Si otro guardó el mismo nombre en el medio, lo frena el índice (F27·19).
    const creating = this.prisma.$transaction(async (tx) => {
      const material = await tx.material.create({
        data: {
          name: input.name,
          sku: input.sku ?? null,
          type: input.type,
          unit: input.unit,
          parentId: input.parentId ?? null,
          brand: input.brand ?? null,
          color: input.color ?? null,
          colorHex: input.colorHex ?? null,
          densityGCm3: input.densityGCm3 ?? null,
          wastePct: input.wastePct ?? 5,
          replenishmentMarkupPct: input.replenishmentMarkupPct ?? 15,
          currentStock: initialStock,
          minStock: input.minStock ?? 0,
          lowStockAlert: input.lowStockAlert ?? true,
          notes: input.notes ?? null,
          imageUrl: input.imageUrl ?? null,
        },
      });
      if (initialStock !== 0) {
        await tx.stockMovement.create({
          data: {
            materialId: material.id,
            type: StockMovementType.ADJUSTMENT,
            quantity: initialStock,
            notes: INITIAL_STOCK_NOTE,
            createdById: actorId,
          },
        });
      }
      return material;
    });
    const created = await creating.catch(nameTakenIfRace(checkName));
    await this.audit.record({
      actorId,
      entity: 'Material',
      entityId: created.id,
      action: 'create',
      after: { ...materialAuditSnapshot(created), currentStock: initialStock },
    });
    return this.get(created.id);
  }

  /**
   * Edita un insumo sin tocar su stock: el stock se cambia con `adjustStock` (F27·3).
   *
   * Reactivar uno inactivo (`isActive: true`) es el camino inverso de `remove`
   * (F26·5): un filamento se desactiva con sus colores y vuelve con ellos, y un
   * color vuelve con su filamento si estaba inactivo, porque los selectores
   * (`activeOnly`) no muestran los colores de un filamento inactivo. Los otros
   * colores de ese filamento quedan como estaban.
   */
  async update(id: string, input: MaterialUpdate, actorId: string): Promise<MaterialDto> {
    const existing = await this.prisma.material.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Insumo inexistente');

    if (input.sku) {
      const conflict = await this.prisma.material.findFirst({
        where: { sku: input.sku, NOT: { id } },
      });
      if (conflict) throw new ConflictException('SKU ya registrado');
    }

    // parentId is part of the structural identity — can't be reassigned after creation.
    if (input.parentId !== undefined && (input.parentId ?? null) !== existing.parentId) {
      throw new BadRequestException(
        'No se puede cambiar la jerarquía de un insumo. Eliminá y recreá si necesitás reagrupar.',
      );
    }

    // El nombre y el tipo, como quedarían: no pueden ser los de otro (F27·19, D64).
    const nameKey: MaterialNameKey = {
      name: input.name ?? existing.name,
      type: input.type ?? existing.type,
      parentId: existing.parentId,
      exceptId: id,
    };
    const checkName = () => this.assertNameFree(nameKey, 'edit');
    if (input.name !== undefined || input.type !== undefined) await checkName();

    const { parentId: _ignored, ...updateData } = input;
    void _ignored;

    const reactivating = input.isActive === true && !existing.isActive;
    const related: Prisma.MaterialWhereInput = existing.parentId
      ? { id: existing.parentId, isActive: false }
      : { parentId: id, isActive: false };
    // Los que vuelven con este (su filamento o sus colores), para la auditoría.
    const alsoReactivated = reactivating
      ? await this.prisma.material.findMany({
          where: related,
          select: { name: true },
          orderBy: { name: 'asc' },
        })
      : [];
    // Solo "no existe" es 404: otro error (un SKU que otro tomó en el medio)
    // sale con su motivo (F27·17); un nombre que otro tomó en el medio, con el
    // mismo 409 que la comprobación (F27·19).
    const [updated] = await this.prisma
      .$transaction([
        this.prisma.material.update({ where: { id }, data: updateData }),
        ...(reactivating
          ? [this.prisma.material.updateMany({ where: related, data: { isActive: true } })]
          : []),
      ])
      .catch(nameTakenIfRace(checkName))
      .catch(notFoundIfMissing('Insumo inexistente'));
    const changes = auditChanges(materialAuditSnapshot(existing), materialAuditSnapshot(updated), [
      'name',
    ]);
    if (changes) {
      await this.audit.record({
        actorId,
        entity: 'Material',
        entityId: id,
        action: 'update',
        before: changes.before,
        after: alsoReactivated.length
          ? { ...changes.after, alsoReactivated: alsoReactivated.map((m) => m.name) }
          : changes.after,
      });
    }
    return this.get(id);
  }

  /**
   * Con historia (movimientos de stock, o en una receta si no es filamento) no
   * se borra: queda inactivo, un filamento con sus colores, y lo dice (F27·4).
   * Un color que quedó en variantes de la tienda que ya no lo ofrece también
   * tiene historia (F27·20, D65); uno que la tienda ofrece no se elimina (F27·17).
   */
  async remove(id: string, actorId: string): Promise<RemovalResultDto> {
    const material = await this.prisma.material.findUnique({
      where: { id },
      include: { children: { select: { id: true, name: true }, orderBy: { name: 'asc' } } },
    });
    if (!material) throw new NotFoundException('Insumo inexistente');

    const childIds = material.children.map((c) => c.id);
    const ids = [id, ...childIds];
    const isFilament = material.type === MaterialType.FILAMENT;

    // Collect product references (recipes + piece defaults) to know whether
    // anything depends on this material or any of its variants.
    const [productMaterialRefs, pieceRefs, hasMovements] = await Promise.all([
      this.prisma.productMaterial.findMany({
        where: { materialId: { in: ids } },
        include: { product: { select: { name: true } } },
      }),
      this.prisma.productPiece.findMany({
        where: { defaultFilamentId: { in: ids } },
        include: { product: { select: { name: true } } },
      }),
      this.prisma.stockMovement.count({ where: { materialId: { in: ids } } }),
    ]);

    const productNames = new Set<string>();
    for (const pm of productMaterialRefs) productNames.add(pm.product.name);
    for (const pp of pieceRefs) productNames.add(pp.product.name);
    const usedInProducts = productNames.size > 0;

    // Filaments (parent or variant) can't be removed while any product
    // references them — deleting would silently break the recipe. Force the
    // user to detach the products first.
    if (isFilament && usedInProducts) {
      const names = [...productNames];
      const sample = names.slice(0, 3).join(', ');
      const more = names.length > 3 ? ` y ${names.length - 3} más` : '';
      throw new BadRequestException(
        `No se puede eliminar: ${names.length} producto(s) lo tienen asignado (${sample}${more}). Quitalo del producto primero.`,
      );
    }

    // Un filamento se va con sus colores: la auditoría los nombra.
    const colors = material.children.length ? { colors: material.children.map((c) => c.name) } : {};

    // Non-filament materials with history fall back to soft-delete so we
    // don't lose audit trail or orphan stock movements.
    let hasHistory = usedInProducts || hasMovements > 0;

    if (!hasHistory && isFilament) {
      // Un color que ofrece una opción activa de una publicación de la tienda
      // (o un filamento, por sus colores) no se elimina: la base lo frena, y el
      // 409 dice por qué (F27·17).
      const offeredIn = await this.prisma.webProduct.findMany({
        where: {
          colorOptions: {
            some: {
              isActive: true,
              OR: [
                { filamentLineId: { in: ids } },
                { values: { some: { materialId: { in: ids } } } },
              ],
            },
          },
        },
        select: { name: true },
        orderBy: { name: 'asc' },
      });
      if (offeredIn.length > 0) {
        throw new ConflictException(
          offeredByStoreMessage(
            material.parentId !== null,
            offeredIn.map((p) => p.name),
          ),
        );
      }
      // Uno que ninguna publicación ofrece pero quedó en la tienda cuenta como
      // historia y se desactiva (F27·20, D65): en lugar del 409 genérico de la
      // base, como uno con movimientos.
      hasHistory = await this.leftInStore(ids);
    }

    if (hasHistory) {
      await this.prisma.material.updateMany({
        where: { id: { in: ids } },
        data: { isActive: false },
      });
      await this.audit.record({
        actorId,
        entity: 'Material',
        entityId: id,
        action: 'deactivate',
        before: { name: material.name, isActive: material.isActive },
        after: { name: material.name, isActive: false, ...colors },
      });
      return { outcome: 'deactivated' };
    }

    // Cascade FK handles children rows automatically. Solo "no existe" es 404:
    // otro error sale con su motivo (F27·14).
    await this.prisma.material
      .delete({ where: { id } })
      .catch(notFoundIfMissing('Insumo inexistente'));
    await this.audit.record({
      actorId,
      entity: 'Material',
      entityId: id,
      action: 'delete',
      before: {
        ...materialAuditSnapshot(material),
        currentStock: dec(material.currentStock),
        ...colors,
      },
      after: null,
    });
    return { outcome: 'deleted' };
  }

  /**
   * Si la tienda todavía guarda estos colores (o la línea de filamento) de una
   * publicación que ya no los ofrece: en variantes que los eligieron, que dejaron
   * de venderse cuando el color salió de su opción y que usan pedidos
   * anteriores, o en una opción que salió de la publicación y quedó inactiva con
   * sus variantes. La base no deja borrarlos mientras estén ahí (F27·20).
   */
  private async leftInStore(ids: string[]): Promise<boolean> {
    const counts = await Promise.all([
      this.prisma.webVariantSelection.count({ where: { materialId: { in: ids } } }),
      this.prisma.webColorValue.count({ where: { materialId: { in: ids } } }),
      this.prisma.webColorOption.count({ where: { filamentLineId: { in: ids } } }),
    ]);
    return counts.some((n) => n > 0);
  }

  /**
   * Ajuste manual del stock ("Ajustar stock"): suma o resta `delta` y deja el
   * movimiento con la cantidad con su signo, negativa si resta (F27·3). El padre
   * de un filamento con variantes no acumula stock.
   */
  async adjustStock(
    id: string,
    actorId: string,
    delta: number,
    notes: string | null,
  ): Promise<MaterialDto> {
    if (delta === 0) return this.get(id);
    const material = await this.prisma.material.findUnique({
      where: { id },
      include: { children: { select: { id: true } } },
    });
    if (!material) throw new NotFoundException('Insumo inexistente');
    if (material.type === MaterialType.FILAMENT && material.children.length > 0) {
      throw new BadRequestException(
        'El padre de filamento no acumula stock. Ajustalo en una de sus variantes.',
      );
    }

    const [updated] = await this.prisma.$transaction([
      this.prisma.material.update({
        where: { id },
        data: { currentStock: { increment: delta } },
      }),
      this.prisma.stockMovement.create({
        data: {
          materialId: id,
          type: StockMovementType.ADJUSTMENT,
          quantity: delta,
          notes,
          createdById: actorId,
        },
      }),
    ]);
    // Por cantidad, como el movimiento: sin el costo (F25·8).
    await this.audit.record({
      actorId,
      entity: 'Material',
      entityId: id,
      action: 'stock-adjust',
      before: { name: material.name, currentStock: dec(updated.currentStock.minus(delta)) },
      after: { name: material.name, currentStock: dec(updated.currentStock), delta, notes },
    });
    return this.get(id);
  }

  /**
   * Otro insumo que ya usa ese nombre, sin contar mayúsculas ni espacios de más
   * (F27·19, D64): del mismo tipo entre los de primer nivel, o del mismo
   * filamento entre sus colores. Compara con la misma expresión que los índices
   * únicos de la base.
   */
  async nameHolder(key: MaterialNameKey): Promise<NameHolder | null> {
    const parent =
      key.parentId === null
        ? Prisma.sql`"parentId" IS NULL`
        : Prisma.sql`"parentId" = ${key.parentId}`;
    const except = key.exceptId ? Prisma.sql`AND id <> ${key.exceptId}` : Prisma.empty;
    const [holder] = await this.prisma.$queryRaw<NameHolder[]>`
      SELECT id, name, "isActive" FROM materials
      WHERE type = ${key.type}::"MaterialType" AND ${parent}
        AND ${normalizedName(Prisma.raw('name'))} = ${normalizedName(Prisma.sql`${key.name}`)}
        ${except}
      LIMIT 1`;
    return holder ?? null;
  }

  /** 409 con el nombre del que ya lo usa, si otro insumo lo tiene (F27·19). */
  private async assertNameFree(key: MaterialNameKey, action: 'create' | 'edit'): Promise<void> {
    const holder = await this.nameHolder(key);
    if (!holder) return;
    const parent = key.parentId
      ? await this.prisma.material.findUnique({
          where: { id: key.parentId },
          select: { name: true },
        })
      : null;
    throw nameTaken(
      materialNameTakenMessage(holder, key.type, parent?.name ?? null, action),
      holder,
    );
  }

  private toDto(m: MaterialWithRelations): MaterialDto {
    const current = m.suppliers?.[0];
    const dto: MaterialDto = {
      id: m.id,
      name: m.name,
      sku: m.sku,
      type: m.type,
      unit: m.unit,
      parentId: m.parentId,
      brand: m.brand,
      color: m.color,
      colorHex: m.colorHex,
      densityGCm3: decOrNull(m.densityGCm3),
      wastePct: dec(m.wastePct),
      replenishmentMarkupPct: dec(m.replenishmentMarkupPct),
      currentStock: dec(m.currentStock),
      minStock: dec(m.minStock),
      lowStockAlert: m.lowStockAlert,
      notes: m.notes,
      imageUrl: m.imageUrl,
      isActive: m.isActive,
      currentPrice: current
        ? {
            id: current.id,
            price: dec(current.price),
            packSize: decOrNull(current.packSize),
            packPrice: decOrNull(current.packPrice),
            currency: current.currency,
            supplierName: current.supplier.name,
          }
        : null,
    };
    if (Array.isArray(m.children)) {
      dto.children = m.children.map((c) => this.toDto(c));
    }
    return dto;
  }
}

/**
 * Loose row shape we accept in toDto — supports both top-level rows (with
 * children + suppliers) and nested children (with suppliers only).
 */
type MaterialWithRelations = Material & {
  suppliers?: Array<
    Prisma.SupplierMaterialGetPayload<{ include: { supplier: { select: { name: true } } } }>
  >;
  children?: MaterialWithRelations[];
};
