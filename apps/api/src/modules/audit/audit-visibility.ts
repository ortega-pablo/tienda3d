import type { AuditEntity, AuditLogDto } from '@tienda3d/shared';
import { MARGINS_PERMISSION } from '@/common/decorators/permissions.decorator';
import { MATERIAL_COST_FIELDS } from '../materials/materials.service';
import { PARAMETERS_WITHOUT_MARGINS } from '../parameters/parameters.service';
import { PRODUCT_NOTES_PERMISSION } from '../products/products.service';

/**
 * Lo que de una entrada de la auditoría ve solo quien tiene un permiso: los
 * costos y markups, con "Ver costos y márgenes" (F25·8, D26), y las notas
 * internas de un producto, con `parameter:write`. Son las mismas reglas que las
 * pantallas de cada cosa, así la auditoría no muestra lo que esas esconden.
 */
interface AuditVisibilityRule {
  entity: AuditEntity;
  permission: string;
  /** Las claves del antes y el después que se sacan, o `'all'`: los dos enteros. */
  hide: readonly string[] | 'all';
  /** Si la regla vale para esa entrada (por su `entityId`); sin esto, para todas las de la entidad. */
  appliesTo?: (entityId: string) => boolean;
}

const AUDIT_VISIBILITY_RULES: readonly AuditVisibilityRule[] = [
  // Un parámetro de costo (mano de obra, energía, contingencia…): su `entityId` es la clave.
  {
    entity: 'GlobalParam',
    permission: MARGINS_PERMISSION,
    hide: 'all',
    appliesTo: (key) => !PARAMETERS_WITHOUT_MARGINS.includes(key),
  },
  // Las escalas de una categoría y de los llaveros son markups.
  { entity: 'CategoryPriceTier', permission: MARGINS_PERMISSION, hide: 'all' },
  { entity: 'KeychainScaleTier', permission: MARGINS_PERMISSION, hide: 'all' },
  // Los precios de un insumo son todo costo, como su pantalla.
  { entity: 'SupplierMaterial', permission: MARGINS_PERMISSION, hide: 'all' },
  { entity: 'Material', permission: MARGINS_PERMISSION, hide: MATERIAL_COST_FIELDS },
  { entity: 'CustomerProduct', permission: MARGINS_PERMISSION, hide: ['customMarkupPct'] },
  { entity: 'Product', permission: PRODUCT_NOTES_PERMISSION, hide: ['notes'] },
];

/** Saca esas claves de un antes o un después; dice si sacó alguna. */
function withoutKeys(
  value: unknown,
  keys: readonly string[],
): { value: unknown; removed: boolean } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { value, removed: false };
  }
  const entries = Object.entries(value as Record<string, unknown>);
  const kept = entries.filter(([key]) => !keys.includes(key));
  return { value: Object.fromEntries(kept), removed: kept.length < entries.length };
}

/**
 * Una entrada como la puede ver quien tiene esos permisos: sin los datos que
 * le esconden las reglas, y con `redacted` si se le sacó algo. Las claves
 * sacadas se sacan del antes y del después, así no se deduce un valor por el
 * otro.
 */
export function auditLogForViewer<TDate>(
  log: AuditLogDto<TDate>,
  permissions: readonly string[],
): AuditLogDto<TDate> {
  let { before, after } = log;
  let redacted = log.redacted;
  for (const rule of AUDIT_VISIBILITY_RULES) {
    if (rule.entity !== log.entity || permissions.includes(rule.permission)) continue;
    if (rule.appliesTo && !rule.appliesTo(log.entityId)) continue;
    if (rule.hide === 'all') {
      redacted ||= before != null || after != null;
      before = null;
      after = null;
      continue;
    }
    const b = withoutKeys(before, rule.hide);
    const a = withoutKeys(after, rule.hide);
    before = b.value;
    after = a.value;
    redacted ||= b.removed || a.removed;
  }
  return { ...log, before, after, redacted };
}
