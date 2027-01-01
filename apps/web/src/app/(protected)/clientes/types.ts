import type { CustomerTypeKey } from '@tienda3d/shared';

/** Los tipos de cliente, de `@tienda3d/shared` (el selector "Tipo" usa `CUSTOMER_TYPES`). */
export type CustomerType = CustomerTypeKey;

export type CustomerSource = 'SYSTEM' | 'WEB';

export interface CustomerLite {
  id: string;
  name: string;
  type: CustomerType;
  /** Cargado en el sistema o creado por una cuenta de la tienda online. */
  source: CustomerSource;
  /** Hay una cuenta de la tienda vinculada a esta ficha (por email). */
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

/** Una fila del listado: suma cuántos pedidos hizo por la tienda online (F14·8). */
export interface CustomerListItem extends CustomerLite {
  webOrderCount: number;
}

export interface CategoryCommitmentDto {
  id: string;
  customerId: string;
  categoryId: string;
  categoryName: string;
  categoryParentId: string | null;
  minTierQty: number | null;
  monthlyCommitmentQty: number | null;
  isWholesaleSuspended: boolean;
  suspensionReason: string | null;
  suspendedAt: string | null;
}

export interface CustomerProductOverrideDto {
  customerId: string;
  productId: string;
  productName: string;
  /** Llega solo con "Ver costos y márgenes" (F25·8). */
  customMarkupPct?: number | null;
  notes: string | null;
}

/** La ficha de un cliente (`GET /customers/:id`): suma las notas, que el listado no trae. */
export interface CustomerWithRelations extends CustomerLite {
  notes: string | null;
  categoryCommitments: CategoryCommitmentDto[];
  productOverrides: CustomerProductOverrideDto[];
}

/**
 * El resumen del cierre mensual (`POST /customers/cron/monthly-close`, F26·6):
 * `MonthlyCloseSummary` de `customer-cron.service.ts`, con lo que muestra el
 * panel.
 */
export interface MonthlyCloseSummaryDto {
  /** Primer día del mes que se cerró (UTC). */
  closedMonth: string;
  /** El mes ya estaba cerrado: no se evaluó ni suspendió a nadie (F26·7, D49). */
  alreadyClosed: boolean;
  /** Cuándo se cerró el mes; null si se cerró antes de que el sistema lo guardara. */
  closedAt: string | null;
  /** Compromisos evaluados: los de los mayoristas activos con compromiso mensual (F27·6). */
  evaluatedCommitments: number;
  /** Compromisos suspendidos en este cierre (los que ya estaban, no cuentan). */
  suspendedCommitments: number;
  actions: Array<{
    customerId: string;
    customerName: string;
    categoryId: string;
    categoryName: string;
    unitsSold: number;
    committedQty: number;
    fulfilled: boolean;
    suspended: boolean;
  }>;
}

export interface CategoryNode {
  id: string;
  name: string;
  parentId: string | null;
  isActive: boolean;
  children?: CategoryNode[];
}

export interface ChannelLite {
  id: string;
  name: string;
  slug: string;
  icon: string | null;
  kind: 'DIRECT_SALE' | 'CASH' | 'MARKETPLACE' | 'CUSTOM';
  isActive: boolean;
}

export interface ProductSummaryDto {
  id: string;
  name: string;
  isActive: boolean;
  categoryId: string | null;
  categoryName: string | null;
}

export const TYPE_LABEL: Record<CustomerType, string> = {
  STANDARD: 'Estándar',
  WHOLESALE: 'Mayorista',
  CONSIGNMENT: 'Consignación',
  SPECIAL: 'Especial',
};

export const TYPE_DESCRIPTION: Record<CustomerType, string> = {
  STANDARD:
    'Puede comprar todo el catálogo, sin piso ni productos asignados. Así llegan los que se registran en la tienda.',
  WHOLESALE: 'Compras recurrentes con piso de tier por categoría asociada.',
  CONSIGNMENT: 'Revende los productos. Sin comisión de canal ni marketing.',
  SPECIAL: 'Trato caso a caso con productos puntuales asignados.',
};
