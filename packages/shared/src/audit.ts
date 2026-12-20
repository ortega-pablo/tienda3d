/**
 * Las entidades que registra la auditoría, con cómo las nombra la pantalla
 * (F27·8, D39). `AuditService.record` solo acepta estas claves: una entidad
 * nueva en la auditoría tiene que sumarse acá, y así la pantalla la ofrece en
 * su filtro.
 */
export const AUDIT_ENTITY_LABELS = {
  Customer: 'Cliente',
  CustomerCategoryCommitment: 'Categoría de un cliente',
  CustomerProduct: 'Producto de un cliente especial',
  User: 'Usuario',
  Role: 'Rol',
  Product: 'Producto',
  Material: 'Insumo',
  SupplierMaterial: 'Precio de insumo',
  Supplier: 'Proveedor',
  Channel: 'Canal',
  CategoryPriceTier: 'Escalas de una categoría',
  GlobalParam: 'Parámetro',
  KeychainDefaults: 'Configuración de llaveros',
  KeychainScaleTier: 'Escala de llaveros',
  Quote: 'Cotización',
  ProductionOrder: 'Producción',
  WebProduct: 'Publicación de la tienda',
  WebVariant: 'Variante de la tienda',
  WebImage: 'Imagen de la tienda',
  WebCategory: 'Categoría de la tienda',
  WebOrder: 'Pedido web',
  WebQuoteRequest: 'Solicitud de personalización',
  EcommerceSettings: 'Ajustes de la tienda',
  EcommercePayments: 'Medios de pago',
  DatabaseBackup: 'Respaldo',
} as const;

export type AuditEntity = keyof typeof AUDIT_ENTITY_LABELS;

/** El nombre de una entidad para la pantalla; una que no conoce sale tal cual. */
export function auditEntityLabel(entity: string): string {
  return (AUDIT_ENTITY_LABELS as Record<string, string>)[entity] ?? entity;
}

/**
 * Una entrada de la auditoría (`GET /audit`). `TDate` es `Date` en la API y
 * `string` en el panel, como en las cotizaciones.
 */
export interface AuditLogDto<TDate = string> {
  id: string;
  /** Quién hizo el cambio; `null` si lo hizo el sistema solo (un proceso o el servidor). */
  actorId: string | null;
  actorName: string | null;
  entity: string;
  entityId: string;
  action: string;
  before: unknown;
  after: unknown;
  /**
   * A la entrada se le sacaron datos que quien pide no ve con sus permisos: los
   * costos y markups sin "Ver costos y márgenes" (F25·8) o las notas internas de
   * un producto sin `parameter:write`.
   */
  redacted: boolean;
  at: TDate;
}

/** Alguien que hizo cambios: las opciones del filtro "Usuario" (`GET /audit/actors`). */
export interface AuditActorDto {
  id: string;
  name: string;
  email: string;
}
