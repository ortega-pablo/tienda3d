import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  Customer,
  CustomerCategoryCommitment,
  CustomerProduct,
  CustomerSource,
  CustomerSuspensionReason,
  CustomerType,
  Prisma,
} from '@prisma/client';
import type { RemovalResultDto } from '@tienda3d/shared';
import { STORE_CATALOG_PERMISSION } from '@/common/decorators/permissions.decorator';
import { PrismaService } from '@/common/prisma/prisma.service';
import { dec, decOrNull } from '@/common/utils/decimal';
import { auditChanges, type AuditSnapshot } from '../audit/audit-changes';
import { AuditService } from '../audit/audit.service';
import { visibleQuotes } from '../pricing/no-invoice';
import type { CustomerPricingProfile } from '../pricing/pricing.types';

export interface CustomerLite {
  id: string;
  name: string;
  type: CustomerType;
  /** Cargado en el sistema o creado por una cuenta de la tienda online (F13·8). */
  source: CustomerSource;
  /** Hay una cuenta de la tienda vinculada a esta ficha (por email, F13·8). */
  webAccountLinked: boolean;
  email: string | null;
  phone: string | null;
  taxId: string | null;
  isActive: boolean;
  hasPortalAccess: boolean;
  skipChannelCommission: boolean;
  skipMarketing: boolean;
  skipRegime: boolean;
  skipReinvestment: boolean;
}

export interface CustomerCategoryCommitmentDto {
  id: string;
  customerId: string;
  categoryId: string;
  categoryName: string;
  /** parentId de la categoría asociada — null si es categoría padre. */
  categoryParentId: string | null;
  minTierQty: number | null;
  monthlyCommitmentQty: number | null;
  isWholesaleSuspended: boolean;
  suspensionReason: string | null;
  suspendedAt: Date | null;
}

export interface CustomerProductOverrideDto {
  customerId: string;
  productId: string;
  productName: string;
  customMarkupPct: number | null;
  notes: string | null;
}

/**
 * Vista completa de un cliente con todas sus relaciones de pricing.
 * Suficiente para construir el `CustomerPricingProfile` que aplica el motor
 * para cualquier producto del catálogo del cliente.
 */
/** Una fila del listado: suma cuántos pedidos hizo por la tienda online (F14·8). */
export interface CustomerListItem extends CustomerLite {
  webOrderCount: number;
}

export interface CustomerWithRelations extends CustomerLite {
  categoryCommitments: CustomerCategoryCommitmentDto[];
  productOverrides: CustomerProductOverrideDto[];
}

/**
 * La ficha de un cliente, la que devuelven las rutas de Clientes: suma las notas
 * (F27·5), que la ficha muestra y edita. No van en `CustomerWithRelations`
 * porque ese se copia entero en la foto del cliente de cada cotización.
 */
export interface CustomerDetail extends CustomerWithRelations {
  notes: string | null;
}

/**
 * Si el piso de escala, el compromiso del mes y la suspensión de las categorías
 * de un cliente valen (F27·6): son del trato mayorista. Un cliente que pasa a
 * consignación, especial o estándar conserva sus categorías, pero esos datos
 * dejan de valer en los precios, en el cierre mensual y en la tienda. Quedan
 * guardados tal como estaban y, si vuelve a ser mayorista, vuelven a valer.
 */
export const hasWholesaleTerms = (type: CustomerType): boolean => type === CustomerType.WHOLESALE;

/** Un cliente con sus productos asignados sin el markup propio de cada uno. */
export type CustomerWithoutMargins<T extends CustomerWithRelations = CustomerWithRelations> = Omit<
  T,
  'productOverrides'
> & {
  productOverrides: Array<Omit<CustomerProductOverrideDto, 'customMarkupPct'>>;
};

/**
 * Un cliente sin el markup propio de sus productos (cliente especial), para
 * quien no tiene "Ver costos y márgenes" (F25·8, D26): ve qué productos tiene
 * asignados y sus notas.
 */
export function customerWithoutMargins<T extends CustomerWithRelations>(
  customer: T,
): CustomerWithoutMargins<T> {
  return {
    ...customer,
    productOverrides: customer.productOverrides.map(
      ({ customMarkupPct: _markup, ...override }) => override,
    ),
  };
}

@Injectable()
export class CustomersService {
  constructor(private readonly prisma: PrismaService) {}

  /** Listado de cotizaciones del cliente (resumen). */
  /**
   * `noInvoice`: si quien pide tiene "Ver precios sin factura" (F25·3); sin él,
   * las cotizaciones del canal sin factura no aparecen.
   */
  async listQuotes(
    customerId: string,
    noInvoice: boolean,
  ): Promise<
    Array<{
      id: string;
      code: string;
      type: 'PRODUCT' | 'ADHOC';
      status: string;
      total: number;
      itemCount: number;
      createdAt: Date;
    }>
  > {
    const customer = await this.prisma.customer.findUnique({ where: { id: customerId } });
    if (!customer) throw new NotFoundException('Cliente inexistente');
    const quotes = await this.prisma.quote.findMany({
      where: { AND: [{ customerId }, visibleQuotes(noInvoice)] },
      orderBy: { createdAt: 'desc' },
      include: { items: { select: { id: true } } },
      take: 100,
    });
    return quotes.map((q) => ({
      id: q.id,
      code: q.code,
      type: q.type,
      status: q.status,
      total: dec(q.total),
      itemCount: q.items.length,
      createdAt: q.createdAt,
    }));
  }

  /** Volúmenes mensuales por categoría (últimos N meses). */
  async listVolumes(
    customerId: string,
    monthsBack = 12,
  ): Promise<
    Array<{
      categoryId: string;
      categoryName: string;
      monthStart: Date;
      unitsSold: number;
      committedQty: number | null;
      unfulfilled: boolean;
    }>
  > {
    const customer = await this.prisma.customer.findUnique({ where: { id: customerId } });
    if (!customer) throw new NotFoundException('Cliente inexistente');
    const earliest = new Date();
    earliest.setUTCMonth(earliest.getUTCMonth() - monthsBack);
    earliest.setUTCDate(1);
    earliest.setUTCHours(0, 0, 0, 0);

    const rows = await this.prisma.customerMonthlyVolume.findMany({
      where: { customerId, monthStart: { gte: earliest } },
      include: { category: { select: { name: true } } },
      orderBy: [{ monthStart: 'desc' }, { categoryId: 'asc' }],
    });
    return rows.map((r) => ({
      categoryId: r.categoryId,
      categoryName: r.category.name,
      monthStart: r.monthStart,
      unitsSold: dec(r.unitsSold),
      committedQty: r.committedQty,
      unfulfilled: r.unfulfilled,
    }));
  }

  async list(
    filters: { activeOnly?: boolean; type?: CustomerType } = {},
  ): Promise<CustomerListItem[]> {
    const where: Prisma.CustomerWhereInput = {};
    if (filters.activeOnly) where.isActive = true;
    if (filters.type) where.type = filters.type;

    const rows = await this.prisma.customer.findMany({
      where,
      orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
      include: { _count: { select: { webOrders: true } } },
    });
    return rows.map((c) => ({ ...this.toLite(c), webOrderCount: c._count.webOrders }));
  }

  /**
   * El cliente con lo que usa el motor de precios: sus categorías y sus
   * productos asignados, sin las notas. Es lo que se copia en la foto del
   * cliente de una cotización.
   */
  async getWithRelations(id: string): Promise<CustomerWithRelations> {
    const { notes: _notes, ...customer } = await this.getDetail(id);
    return customer;
  }

  /** La ficha de un cliente: lo de `getWithRelations` más sus notas (F27·5). */
  async getDetail(id: string): Promise<CustomerDetail> {
    const c = await this.prisma.customer.findUnique({
      where: { id },
      include: {
        categoryCommitments: {
          include: { category: { select: { name: true, parentId: true } } },
          orderBy: { createdAt: 'asc' },
        },
        allowedProducts: {
          include: { product: { select: { name: true } } },
        },
      },
    });
    if (!c) throw new NotFoundException('Cliente inexistente');

    return {
      ...this.toLite(c),
      notes: c.notes,
      categoryCommitments: c.categoryCommitments.map((cc) => ({
        id: cc.id,
        customerId: cc.customerId,
        categoryId: cc.categoryId,
        categoryName: cc.category.name,
        categoryParentId: cc.category.parentId,
        minTierQty: cc.minTierQty,
        monthlyCommitmentQty: cc.monthlyCommitmentQty,
        isWholesaleSuspended: cc.isWholesaleSuspended,
        suspensionReason: cc.suspensionReason,
        suspendedAt: cc.suspendedAt,
      })),
      productOverrides: c.allowedProducts.map((p) => ({
        customerId: p.customerId,
        productId: p.productId,
        productName: p.product.name,
        customMarkupPct: decOrNull(p.customMarkupPct),
        notes: p.notes,
      })),
    };
  }

  /**
   * Resuelve el `CustomerPricingProfile` aplicado a un producto específico
   * para un cliente.
   *
   * - skipFlags vienen del Customer.
   * - customMarkupPct viene de CustomerProduct si hay override para ese producto (SPECIAL).
   * - minTierQty viene del CustomerCategoryCommitment de la categoría del producto:
   *   - Si la categoría del producto está asociada directamente, usa ese commitment.
   *   - Si no, busca el commitment de la categoría padre.
   *   - Si el commitment está suspendido, ignora el piso (cliente paga al precio público).
   *   - Si el cliente no es mayorista, no hay piso (F27·6, `hasWholesaleTerms`).
   */
  async resolveProductProfile(
    customerId: string,
    productId: string,
    /**
     * Cliente ya cargado. Los callers que arman una cotización lo tienen en la
     * mano: sin esto, cada ítem disparaba un `getWithRelations` completo (con
     * commitments y overrides) sólo para releer lo mismo.
     */
    preloaded?: CustomerWithRelations,
  ): Promise<CustomerPricingProfile & { skipMarketing: boolean; skipReinvestment: boolean }> {
    const customer = preloaded ?? (await this.getWithRelations(customerId));
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      select: {
        id: true,
        categoryId: true,
        category: { select: { parentId: true } },
      },
    });
    if (!product) throw new NotFoundException('Producto inexistente');

    // Override por producto (solo SPECIAL).
    const override = customer.productOverrides.find((p) => p.productId === productId);

    // Buscar commitment que aplique: subcategoría primero, padre después.
    let commitment: CustomerCategoryCommitmentDto | undefined;
    if (product.categoryId) {
      commitment = customer.categoryCommitments.find((cc) => cc.categoryId === product.categoryId);
      if (!commitment && product.category?.parentId) {
        commitment = customer.categoryCommitments.find(
          (cc) => cc.categoryId === product.category!.parentId,
        );
      }
    }

    const minTierQty =
      commitment && hasWholesaleTerms(customer.type) && !commitment.isWholesaleSuspended
        ? (commitment.minTierQty ?? undefined)
        : undefined;

    return {
      skipChannelCommission: customer.skipChannelCommission,
      skipMarketing: customer.skipMarketing,
      skipRegime: customer.skipRegime,
      skipReinvestment: customer.skipReinvestment,
      customMarkupPct: override?.customMarkupPct ?? undefined,
      minTierQty: minTierQty ?? undefined,
    };
  }

  /**
   * Determina si un cliente puede comprar un producto según su tipo:
   *   STANDARD/CONSIGNMENT → todos los activos.
   *   WHOLESALE → solo si la categoría del producto está entre los
   *               commitments del cliente (directa o vía padre).
   *   SPECIAL → solo si está en CustomerProduct.
   */
  async canBuy(
    customerId: string,
    productId: string,
    /** Cliente ya cargado (ver resolveProductProfile). */
    preloaded?: CustomerWithRelations,
  ): Promise<boolean> {
    const [customer, product] = await Promise.all([
      preloaded ? Promise.resolve(preloaded) : this.getWithRelations(customerId),
      this.prisma.product.findUnique({
        where: { id: productId },
        select: {
          id: true,
          isActive: true,
          categoryId: true,
          category: { select: { parentId: true } },
        },
      }),
    ]);
    if (!product || !product.isActive) return false;

    switch (customer.type) {
      case CustomerType.STANDARD:
        return true;
      case CustomerType.SPECIAL:
        return customer.productOverrides.some((o) => o.productId === productId);
      case CustomerType.WHOLESALE:
      case CustomerType.CONSIGNMENT: {
        // Tanto mayoristas como consignación filtran por categorías
        // habilitadas. Sin commitments → no ve nada (modo estricto:
        // fuerza al admin a configurar antes de que el cliente compre).
        if (!product.categoryId) return false;
        return customer.categoryCommitments.some(
          (cc) =>
            cc.categoryId === product.categoryId ||
            (product.category?.parentId != null && cc.categoryId === product.category.parentId),
        );
      }
    }
  }

  private toLite(c: {
    id: string;
    name: string;
    type: CustomerType;
    source: CustomerSource;
    externalId: string | null;
    email: string | null;
    phone: string | null;
    taxId: string | null;
    isActive: boolean;
    hasPortalAccess: boolean;
    skipChannelCommission: boolean;
    skipMarketing: boolean;
    skipRegime: boolean;
    skipReinvestment: boolean;
  }): CustomerLite {
    return {
      id: c.id,
      name: c.name,
      type: c.type,
      source: c.source,
      webAccountLinked: c.externalId !== null,
      email: c.email,
      phone: c.phone,
      taxId: c.taxId,
      isActive: c.isActive,
      hasPortalAccess: c.hasPortalAccess,
      skipChannelCommission: c.skipChannelCommission,
      skipMarketing: c.skipMarketing,
      skipRegime: c.skipRegime,
      skipReinvestment: c.skipReinvestment,
    };
  }
}

// Para evitar warnings de unused import en caso de ajuste de tipos.
void dec;

// ----------------------------------------------------------------------------
// Inputs (extiendo el service con CRUD completo).
// ----------------------------------------------------------------------------

export interface CustomerInput {
  name: string;
  type?: CustomerType;
  email?: string | null;
  phone?: string | null;
  taxId?: string | null;
  notes?: string | null;
  isActive?: boolean;
  skipChannelCommission?: boolean;
  skipMarketing?: boolean;
  skipRegime?: boolean;
  skipReinvestment?: boolean;
  hasPortalAccess?: boolean;
}

export interface CategoryCommitmentInput {
  categoryId: string;
  minTierQty?: number | null;
  monthlyCommitmentQty?: number | null;
  notes?: string | null;
}

export interface CustomerProductInput {
  productId: string;
  customMarkupPct?: number | null;
  notes?: string | null;
}

/**
 * Abrir o cerrar el catálogo de un cliente en la tienda (`hasPortalAccess`)
 * pide "Habilitar el catálogo en la tienda" (F25·4, D28). Mandar el valor que
 * ya tiene no es un cambio: la ficha manda todos sus campos al guardar.
 */
function assertCanChangeStoreCatalog(
  current: boolean,
  requested: boolean | undefined,
  storeCatalog: boolean,
) {
  if (storeCatalog || requested === undefined || requested === current) return;
  throw new ForbiddenException(`Permiso requerido: ${STORE_CATALOG_PERMISSION}`);
}

/**
 * La ficha de un cliente en la auditoría (F27·8): sus datos, el tipo, las
 * condiciones de precio (los "Pricing flags") y el catálogo en la tienda.
 */
function customerAuditSnapshot(c: Customer): AuditSnapshot {
  return {
    name: c.name,
    type: c.type,
    email: c.email,
    phone: c.phone,
    taxId: c.taxId,
    notes: c.notes,
    isActive: c.isActive,
    skipChannelCommission: c.skipChannelCommission,
    skipMarketing: c.skipMarketing,
    skipRegime: c.skipRegime,
    skipReinvestment: c.skipReinvestment,
    hasPortalAccess: c.hasPortalAccess,
  };
}

/** Una categoría de un cliente (mayorista o consignación) en la auditoría, con quién es y cuál. */
function commitmentAuditSnapshot(
  row: CustomerCategoryCommitment,
  names: { customer: string; category: string },
): AuditSnapshot {
  return {
    ...names,
    minTierQty: row.minTierQty,
    monthlyCommitmentQty: row.monthlyCommitmentQty,
    isWholesaleSuspended: row.isWholesaleSuspended,
    suspensionReason: row.suspensionReason,
    suspendedAt: row.suspendedAt?.toISOString() ?? null,
    notes: row.notes,
  };
}

/**
 * Un producto asignado a un cliente especial en la auditoría. El markup propio
 * lo ve en la pantalla solo quien tiene "Ver costos y márgenes" (F25·8,
 * `auditLogForViewer`).
 */
function customerProductAuditSnapshot(
  row: CustomerProduct,
  names: { customer: string; product: string },
): AuditSnapshot {
  return { ...names, customMarkupPct: decOrNull(row.customMarkupPct), notes: row.notes };
}

/**
 * Cada cambio de un cliente desde el panel queda en la auditoría con quién lo
 * hizo y el antes y el después (F27·8, D39): la ficha y sus condiciones, el
 * catálogo en la tienda, sus categorías y compromisos (también suspenderlos o
 * reactivarlos a mano), sus productos asignados y el borrado.
 */
@Injectable()
export class CustomersWriteService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** `storeCatalog`: si quien pide tiene "Habilitar el catálogo en la tienda". */
  async create(
    input: CustomerInput,
    storeCatalog: boolean,
    actorId: string,
  ): Promise<{ id: string }> {
    // Un cliente nuevo nace sin catálogo en la tienda.
    assertCanChangeStoreCatalog(false, input.hasPortalAccess, storeCatalog);
    if (input.email) {
      const exists = await this.prisma.customer.findUnique({ where: { email: input.email } });
      if (exists) throw new ConflictException('Ya existe un cliente con ese email');
    }

    // Defaults sugeridos por preset (el front los puede pisar manualmente).
    const presetFlags = computePresetFlags(input.type ?? CustomerType.WHOLESALE);

    const created = await this.prisma.customer.create({
      data: {
        name: input.name.trim(),
        type: input.type ?? CustomerType.WHOLESALE,
        email: input.email ?? null,
        phone: input.phone ?? null,
        taxId: input.taxId ?? null,
        notes: input.notes ?? null,
        isActive: input.isActive ?? true,
        skipChannelCommission: input.skipChannelCommission ?? presetFlags.skipChannelCommission,
        skipMarketing: input.skipMarketing ?? presetFlags.skipMarketing,
        skipRegime: input.skipRegime ?? presetFlags.skipRegime,
        skipReinvestment: input.skipReinvestment ?? presetFlags.skipReinvestment,
        hasPortalAccess: input.hasPortalAccess ?? false,
      },
    });
    await this.audit.record({
      actorId,
      entity: 'Customer',
      entityId: created.id,
      action: 'create',
      after: customerAuditSnapshot(created),
    });
    return { id: created.id };
  }

  /** `storeCatalog`: si quien pide tiene "Habilitar el catálogo en la tienda". */
  async update(
    id: string,
    input: Partial<CustomerInput>,
    storeCatalog: boolean,
    actorId: string,
  ): Promise<{ id: string }> {
    const existing = await this.prisma.customer.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Cliente inexistente');
    assertCanChangeStoreCatalog(existing.hasPortalAccess, input.hasPortalAccess, storeCatalog);

    if (input.email && input.email !== existing.email) {
      const conflict = await this.prisma.customer.findFirst({
        where: { email: input.email, NOT: { id } },
      });
      if (conflict) throw new ConflictException('Ya existe un cliente con ese email');
    }
    const updated = await this.prisma.customer.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.type !== undefined ? { type: input.type } : {}),
        ...(input.email !== undefined ? { email: input.email } : {}),
        ...(input.phone !== undefined ? { phone: input.phone } : {}),
        ...(input.taxId !== undefined ? { taxId: input.taxId } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        ...(input.skipChannelCommission !== undefined
          ? { skipChannelCommission: input.skipChannelCommission }
          : {}),
        ...(input.skipMarketing !== undefined ? { skipMarketing: input.skipMarketing } : {}),
        ...(input.skipRegime !== undefined ? { skipRegime: input.skipRegime } : {}),
        ...(input.skipReinvestment !== undefined
          ? { skipReinvestment: input.skipReinvestment }
          : {}),
        ...(input.hasPortalAccess !== undefined ? { hasPortalAccess: input.hasPortalAccess } : {}),
      },
    });
    // La ficha manda todos sus campos al guardar: queda solo lo que cambió.
    const changes = auditChanges(customerAuditSnapshot(existing), customerAuditSnapshot(updated), [
      'name',
    ]);
    if (changes) {
      await this.audit.record({
        actorId,
        entity: 'Customer',
        entityId: id,
        action: 'update',
        ...changes,
      });
    }
    return { id };
  }

  /**
   * Con cotizaciones, pedidos o solicitudes de la tienda no se borra: queda
   * inactivo y lo dice (F27·4). Un pedido web y una solicitud de personalización
   * cuentan como historia igual que una cotización (D48): la base no deja borrar
   * un cliente que los tiene.
   */
  async remove(id: string, actorId: string): Promise<RemovalResultDto> {
    const c = await this.prisma.customer.findUnique({
      where: { id },
      include: { _count: { select: { quotes: true, webOrders: true, webQuoteRequests: true } } },
    });
    if (!c) throw new NotFoundException('Cliente inexistente');

    // Con historia → soft delete (preserva snapshots, pedidos y solicitudes).
    if (c._count.quotes > 0 || c._count.webOrders > 0 || c._count.webQuoteRequests > 0) {
      await this.prisma.customer.update({ where: { id }, data: { isActive: false } });
      await this.audit.record({
        actorId,
        entity: 'Customer',
        entityId: id,
        action: 'deactivate',
        before: { name: c.name, isActive: c.isActive },
        after: { name: c.name, isActive: false },
      });
      return { outcome: 'deactivated' };
    }
    await this.prisma.customer.delete({ where: { id } });
    await this.audit.record({
      actorId,
      entity: 'Customer',
      entityId: id,
      action: 'delete',
      before: customerAuditSnapshot(c),
      after: null,
    });
    return { outcome: 'deleted' };
  }

  // ---- Commitments por categoría ----

  async upsertCommitment(
    customerId: string,
    input: CategoryCommitmentInput,
    actorId: string,
  ): Promise<{ id: string }> {
    const customer = await this.prisma.customer.findUnique({ where: { id: customerId } });
    if (!customer) throw new NotFoundException('Cliente inexistente');

    // Commitments aplican a WHOLESALE (con piso de tier + compromiso mensual)
    // y a CONSIGNMENT (solo on/off por categoría — los campos wholesale se
    // ignoran). STANDARD es walk-in y SPECIAL filtra por productos, no por
    // categorías.
    if (customer.type !== CustomerType.WHOLESALE && customer.type !== CustomerType.CONSIGNMENT) {
      throw new BadRequestException(
        'Las categorías habilitadas solo aplican a clientes WHOLESALE o CONSIGNMENT',
      );
    }

    const category = await this.prisma.category.findUnique({ where: { id: input.categoryId } });
    if (!category) throw new BadRequestException('Categoría inexistente');

    if (input.minTierQty != null && input.minTierQty < 1) {
      throw new BadRequestException('minTierQty debe ser ≥ 1');
    }
    if (input.monthlyCommitmentQty != null && input.monthlyCommitmentQty < 1) {
      throw new BadRequestException('monthlyCommitmentQty debe ser ≥ 1');
    }

    // Para CONSIGNMENT los campos wholesale-only siempre van a null —
    // garantía server-side aunque el frontend los envíe por error.
    const isWholesale = customer.type === CustomerType.WHOLESALE;
    const minTierQty = isWholesale ? (input.minTierQty ?? null) : null;
    const monthlyCommitmentQty = isWholesale ? (input.monthlyCommitmentQty ?? null) : null;

    const previous = await this.prisma.customerCategoryCommitment.findUnique({
      where: { customerId_categoryId: { customerId, categoryId: input.categoryId } },
    });
    const row = await this.prisma.customerCategoryCommitment.upsert({
      where: { customerId_categoryId: { customerId, categoryId: input.categoryId } },
      create: {
        customerId,
        categoryId: input.categoryId,
        minTierQty,
        monthlyCommitmentQty,
        notes: input.notes ?? null,
      },
      update: {
        ...(isWholesale && input.minTierQty !== undefined
          ? { minTierQty: input.minTierQty }
          : !isWholesale
            ? { minTierQty: null }
            : {}),
        ...(isWholesale && input.monthlyCommitmentQty !== undefined
          ? { monthlyCommitmentQty: input.monthlyCommitmentQty }
          : !isWholesale
            ? { monthlyCommitmentQty: null }
            : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
      },
    });
    const names = { customer: customer.name, category: category.name };
    const after = commitmentAuditSnapshot(row, names);
    if (!previous) {
      await this.audit.record({
        actorId,
        entity: 'CustomerCategoryCommitment',
        entityId: row.id,
        action: 'create',
        after,
      });
    } else {
      const changes = auditChanges(commitmentAuditSnapshot(previous, names), after, [
        'customer',
        'category',
      ]);
      if (changes) {
        await this.audit.record({
          actorId,
          entity: 'CustomerCategoryCommitment',
          entityId: row.id,
          action: 'update',
          ...changes,
        });
      }
    }
    return { id: row.id };
  }

  async removeCommitment(customerId: string, commitmentId: string, actorId: string): Promise<void> {
    const row = await this.findCommitment(customerId, commitmentId);
    await this.prisma.customerCategoryCommitment.delete({ where: { id: commitmentId } });
    await this.audit.record({
      actorId,
      entity: 'CustomerCategoryCommitment',
      entityId: commitmentId,
      action: 'delete',
      before: commitmentAuditSnapshot(row, {
        customer: row.customer.name,
        category: row.category.name,
      }),
      after: null,
    });
  }

  /**
   * Suspende o reactiva a mano el mayoreo de una categoría de un cliente. Queda
   * en la auditoría como `suspend` o `reactivate`, con quién lo hizo (F27·8); la
   * suspensión del cierre mensual es `auto-suspend`, del sistema.
   */
  async toggleSuspension(
    customerId: string,
    commitmentId: string,
    suspend: boolean,
    actorId: string,
  ): Promise<{ id: string; isWholesaleSuspended: boolean }> {
    const row = await this.findCommitment(customerId, commitmentId);

    const updated = await this.prisma.customerCategoryCommitment.update({
      where: { id: commitmentId },
      data: suspend
        ? {
            isWholesaleSuspended: true,
            suspensionReason: CustomerSuspensionReason.MANUAL_ADMIN,
            suspendedAt: new Date(),
          }
        : {
            isWholesaleSuspended: false,
            suspensionReason: null,
            suspendedAt: null,
          },
    });
    const suspension = (c: CustomerCategoryCommitment): AuditSnapshot => ({
      customer: row.customer.name,
      category: row.category.name,
      isWholesaleSuspended: c.isWholesaleSuspended,
      suspensionReason: c.suspensionReason,
      suspendedAt: c.suspendedAt?.toISOString() ?? null,
    });
    await this.audit.record({
      actorId,
      entity: 'CustomerCategoryCommitment',
      entityId: commitmentId,
      action: suspend ? 'suspend' : 'reactivate',
      before: suspension(row),
      after: suspension(updated),
    });
    return { id: updated.id, isWholesaleSuspended: updated.isWholesaleSuspended };
  }

  /** Un compromiso de ese cliente, con los nombres para la auditoría; 404 si no es suyo. */
  private async findCommitment(customerId: string, commitmentId: string) {
    const row = await this.prisma.customerCategoryCommitment.findUnique({
      where: { id: commitmentId },
      include: { customer: { select: { name: true } }, category: { select: { name: true } } },
    });
    if (!row || row.customerId !== customerId) {
      throw new NotFoundException('Compromiso inexistente');
    }
    return row;
  }

  // ---- Productos asignados (SPECIAL) ----

  async upsertProduct(
    customerId: string,
    input: CustomerProductInput,
    actorId: string,
  ): Promise<void> {
    const customer = await this.prisma.customer.findUnique({ where: { id: customerId } });
    if (!customer) throw new NotFoundException('Cliente inexistente');
    const product = await this.prisma.product.findUnique({ where: { id: input.productId } });
    if (!product) throw new BadRequestException('Producto inexistente');

    const previous = await this.prisma.customerProduct.findUnique({
      where: { customerId_productId: { customerId, productId: input.productId } },
    });
    const row = await this.prisma.customerProduct.upsert({
      where: {
        customerId_productId: { customerId, productId: input.productId },
      },
      create: {
        customerId,
        productId: input.productId,
        customMarkupPct: input.customMarkupPct ?? null,
        notes: input.notes ?? null,
      },
      update: {
        ...(input.customMarkupPct !== undefined ? { customMarkupPct: input.customMarkupPct } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
      },
    });
    const names = { customer: customer.name, product: product.name };
    const entityId = `${customerId}:${input.productId}`;
    const after = customerProductAuditSnapshot(row, names);
    if (!previous) {
      await this.audit.record({
        actorId,
        entity: 'CustomerProduct',
        entityId,
        action: 'create',
        after,
      });
      return;
    }
    const changes = auditChanges(customerProductAuditSnapshot(previous, names), after, [
      'customer',
      'product',
    ]);
    if (changes) {
      await this.audit.record({
        actorId,
        entity: 'CustomerProduct',
        entityId,
        action: 'update',
        ...changes,
      });
    }
  }

  async removeProduct(customerId: string, productId: string, actorId: string): Promise<void> {
    const row = await this.prisma.customerProduct.findUnique({
      where: { customerId_productId: { customerId, productId } },
      include: { customer: { select: { name: true } }, product: { select: { name: true } } },
    });
    if (!row) throw new NotFoundException('Producto no asignado a este cliente');
    await this.prisma.customerProduct.delete({
      where: { customerId_productId: { customerId, productId } },
    });
    await this.audit.record({
      actorId,
      entity: 'CustomerProduct',
      entityId: `${customerId}:${productId}`,
      action: 'delete',
      before: customerProductAuditSnapshot(row, {
        customer: row.customer.name,
        product: row.product.name,
      }),
      after: null,
    });
  }
}

function computePresetFlags(type: CustomerType): {
  skipChannelCommission: boolean;
  skipMarketing: boolean;
  skipRegime: boolean;
  skipReinvestment: boolean;
} {
  switch (type) {
    case CustomerType.CONSIGNMENT:
      return {
        skipChannelCommission: true,
        skipMarketing: true,
        skipRegime: false,
        skipReinvestment: false,
      };
    case CustomerType.SPECIAL:
    case CustomerType.WHOLESALE:
    case CustomerType.STANDARD:
    default:
      return {
        skipChannelCommission: false,
        skipMarketing: false,
        skipRegime: false,
        skipReinvestment: false,
      };
  }
}
