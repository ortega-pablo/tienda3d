import { Injectable, NotFoundException } from '@nestjs/common';
import type { Supplier } from '@prisma/client';
import type { RemovalResultDto } from '@tienda3d/shared';
import { notFoundIfMissing } from '@/common/prisma/prisma-errors';
import { PrismaService } from '@/common/prisma/prisma.service';
import { auditChanges, type AuditSnapshot } from '../audit/audit-changes';
import { AuditService } from '../audit/audit.service';

export interface SupplierDto {
  id: string;
  name: string;
  contact: string | null;
  phone: string | null;
  email: string | null;
  notes: string | null;
  isActive: boolean;
  materialCount: number;
}

export interface SupplierInput {
  name: string;
  contact?: string | null;
  phone?: string | null;
  email?: string | null;
  notes?: string | null;
  isActive?: boolean;
}

/** Un proveedor en la auditoría (F27·8). Sus precios quedan aparte, en cada insumo. */
function supplierAuditSnapshot(s: Supplier): AuditSnapshot {
  return {
    name: s.name,
    contact: s.contact,
    phone: s.phone,
    email: s.email,
    notes: s.notes,
    isActive: s.isActive,
  };
}

/**
 * Cada alta, edición, reactivación y borrado de un proveedor queda en la
 * auditoría con quién lo hizo y el antes y el después (F27·8, D39).
 */
@Injectable()
export class SuppliersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(): Promise<SupplierDto[]> {
    const items = await this.prisma.supplier.findMany({
      orderBy: { name: 'asc' },
      include: { _count: { select: { prices: true } } },
    });
    return items.map((s) => ({
      id: s.id,
      name: s.name,
      contact: s.contact,
      phone: s.phone,
      email: s.email,
      notes: s.notes,
      isActive: s.isActive,
      materialCount: s._count.prices,
    }));
  }

  async create(input: SupplierInput, actorId: string): Promise<SupplierDto> {
    const supplier = await this.prisma.supplier.create({
      data: {
        name: input.name,
        contact: input.contact ?? null,
        phone: input.phone ?? null,
        email: input.email ?? null,
        notes: input.notes ?? null,
        isActive: input.isActive ?? true,
      },
    });
    await this.audit.record({
      actorId,
      entity: 'Supplier',
      entityId: supplier.id,
      action: 'create',
      after: supplierAuditSnapshot(supplier),
    });
    return { ...supplier, materialCount: 0 };
  }

  /**
   * También reactiva uno inactivo (`isActive: true`, F26·5). Solo "no existe"
   * es 404: otro error sale con su motivo (F27·17).
   */
  async update(id: string, input: Partial<SupplierInput>, actorId: string): Promise<SupplierDto> {
    const before = await this.prisma.supplier.findUnique({ where: { id } });
    if (!before) throw new NotFoundException('Proveedor inexistente');
    const supplier = await this.prisma.supplier
      .update({ where: { id }, data: input })
      .catch(notFoundIfMissing('Proveedor inexistente'));
    const changes = auditChanges(supplierAuditSnapshot(before), supplierAuditSnapshot(supplier), [
      'name',
    ]);
    if (changes) {
      await this.audit.record({
        actorId,
        entity: 'Supplier',
        entityId: id,
        action: 'update',
        ...changes,
      });
    }
    const list = await this.list();
    return list.find((s) => s.id === id) as SupplierDto;
  }

  /** Con precios cargados no se borra: queda inactivo y lo dice (F27·4). */
  async remove(id: string, actorId: string): Promise<RemovalResultDto> {
    const before = await this.prisma.supplier.findUnique({ where: { id } });
    if (!before) throw new NotFoundException('Proveedor inexistente');
    const used = await this.prisma.supplierMaterial.count({ where: { supplierId: id } });
    if (used > 0) {
      // Soft-delete to preserve historical prices.
      await this.prisma.supplier.update({ where: { id }, data: { isActive: false } });
      await this.audit.record({
        actorId,
        entity: 'Supplier',
        entityId: id,
        action: 'deactivate',
        before: { name: before.name, isActive: before.isActive },
        after: { name: before.name, isActive: false },
      });
      return { outcome: 'deactivated' };
    }
    // Solo "no existe" es 404: otro error sale con su motivo (F27·14).
    await this.prisma.supplier
      .delete({ where: { id } })
      .catch(notFoundIfMissing('Proveedor inexistente'));
    await this.audit.record({
      actorId,
      entity: 'Supplier',
      entityId: id,
      action: 'delete',
      before: supplierAuditSnapshot(before),
      after: null,
    });
    return { outcome: 'deleted' };
  }
}
