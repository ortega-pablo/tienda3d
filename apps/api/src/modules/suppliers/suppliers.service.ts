import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type Supplier } from '@prisma/client';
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

  /** Un nombre que ya usa otro proveedor no se guarda (F27·19, D64). */
  async create(input: SupplierInput, actorId: string): Promise<SupplierDto> {
    const checkName = () => this.assertNameFree(input.name, null, 'create');
    await checkName();
    const supplier = await this.prisma.supplier
      .create({
        data: {
          name: input.name,
          contact: input.contact ?? null,
          phone: input.phone ?? null,
          email: input.email ?? null,
          notes: input.notes ?? null,
          isActive: input.isActive ?? true,
        },
      })
      .catch(nameTakenIfRace(checkName));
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
   * es 404: otro error sale con su motivo (F27·17), y el nombre de otro
   * proveedor, con el 409 que lo nombra (F27·19).
   */
  async update(id: string, input: Partial<SupplierInput>, actorId: string): Promise<SupplierDto> {
    const before = await this.prisma.supplier.findUnique({ where: { id } });
    if (!before) throw new NotFoundException('Proveedor inexistente');
    const checkName = () => this.assertNameFree(input.name ?? before.name, id, 'edit');
    if (input.name !== undefined) await checkName();
    const supplier = await this.prisma.supplier
      .update({ where: { id }, data: input })
      .catch(nameTakenIfRace(checkName))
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

  /**
   * Otro proveedor que ya usa ese nombre, sin contar mayúsculas ni espacios de
   * más (F27·19, D64), con la misma expresión que el índice único de la base.
   * `exceptId` es el que se edita.
   */
  async nameHolder(name: string, exceptId: string | null): Promise<NameHolder | null> {
    const except = exceptId ? Prisma.sql`AND id <> ${exceptId}` : Prisma.empty;
    const [holder] = await this.prisma.$queryRaw<NameHolder[]>`
      SELECT id, name, "isActive" FROM suppliers
      WHERE ${normalizedName(Prisma.raw('name'))} = ${normalizedName(Prisma.sql`${name}`)}
        ${except}
      LIMIT 1`;
    return holder ?? null;
  }

  /** 409 con el nombre del que ya lo usa, si otro proveedor lo tiene (F27·19). */
  private async assertNameFree(
    name: string,
    exceptId: string | null,
    action: 'create' | 'edit',
  ): Promise<void> {
    const holder = await this.nameHolder(name, exceptId);
    if (!holder) return;
    throw nameTaken(
      nameTakenMessage(`Ya existe un proveedor llamado «${holder.name}»`, holder, action),
      holder,
    );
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
