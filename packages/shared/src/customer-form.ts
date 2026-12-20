/**
 * Los tipos de cliente (`CustomerType` de la API), en el orden del selector
 * "Tipo" de la ficha. Están los cuatro (F27·5): sin "Estándar", la ficha de un
 * cliente que llegó de la tienda mostraba "Mayorista" sin serlo, y elegirlo no
 * cambiaba nada.
 */
export const CUSTOMER_TYPES = ['WHOLESALE', 'CONSIGNMENT', 'SPECIAL', 'STANDARD'] as const;

export type CustomerTypeKey = (typeof CUSTOMER_TYPES)[number];

/** Lo que la ficha de un cliente (`customer-editor.tsx` del panel) muestra y deja editar. */
export interface CustomerFormValues {
  name: string;
  type: CustomerTypeKey;
  email: string;
  phone: string;
  taxId: string;
  notes: string;
  isActive: boolean;
  hasPortalAccess: boolean;
  skipChannelCommission: boolean;
  skipMarketing: boolean;
  skipRegime: boolean;
  skipReinvestment: boolean;
}

/** Los campos de `GET /customers/:id` con los que se llena la ficha. */
export interface CustomerFormSource {
  name: string;
  type: CustomerTypeKey;
  email: string | null;
  phone: string | null;
  taxId: string | null;
  notes: string | null;
  isActive: boolean;
  hasPortalAccess: boolean;
  skipChannelCommission: boolean;
  skipMarketing: boolean;
  skipRegime: boolean;
  skipReinvestment: boolean;
}

/** Lo que manda la ficha al guardar: `POST /customers` o `PATCH /customers/:id`. */
export interface CustomerSaveBody {
  name: string;
  type: CustomerTypeKey;
  email: string | null;
  phone: string | null;
  taxId: string | null;
  notes: string | null;
  isActive: boolean;
  /** Solo con "Habilitar el catálogo en la tienda" (F25·4): sin él, la API da 403 si cambia. */
  hasPortalAccess?: boolean;
  skipChannelCommission: boolean;
  skipMarketing: boolean;
  skipRegime: boolean;
  skipReinvestment: boolean;
}

/**
 * Los valores con los que arranca la ficha: los del cliente o, sin cliente, los
 * de un alta (mayorista, activo y sin catálogo en la tienda). Todo lo que la
 * ficha manda al guardar sale de acá: antes las notas arrancaban vacías y
 * guardar las borraba (F27·5).
 */
export function customerFormValues(customer: CustomerFormSource | null): CustomerFormValues {
  if (!customer) {
    return {
      name: '',
      type: 'WHOLESALE',
      email: '',
      phone: '',
      taxId: '',
      notes: '',
      isActive: true,
      hasPortalAccess: false,
      skipChannelCommission: false,
      skipMarketing: false,
      skipRegime: false,
      skipReinvestment: false,
    };
  }
  return {
    name: customer.name,
    type: customer.type,
    email: customer.email ?? '',
    phone: customer.phone ?? '',
    taxId: customer.taxId ?? '',
    notes: customer.notes ?? '',
    isActive: customer.isActive,
    hasPortalAccess: customer.hasPortalAccess,
    skipChannelCommission: customer.skipChannelCommission,
    skipMarketing: customer.skipMarketing,
    skipRegime: customer.skipRegime,
    skipReinvestment: customer.skipReinvestment,
  };
}

/**
 * El cuerpo que manda la ficha al guardar: solo los campos que muestra, sin
 * espacios de más y con `null` en los vacíos. "Catálogo en la tienda" va solo
 * con su permiso (F25·4). Nunca lleva costos ni markups: el markup propio de un
 * cliente especial se carga en "Productos asignados" y pide "Ver costos y
 * márgenes" (F25·8).
 */
export function customerSaveBody(
  form: CustomerFormValues,
  options: { canStoreCatalog: boolean },
): CustomerSaveBody {
  return {
    name: form.name.trim(),
    type: form.type,
    email: form.email.trim() || null,
    phone: form.phone.trim() || null,
    taxId: form.taxId.trim() || null,
    notes: form.notes.trim() || null,
    isActive: form.isActive,
    ...(options.canStoreCatalog ? { hasPortalAccess: form.hasPortalAccess } : {}),
    skipChannelCommission: form.skipChannelCommission,
    skipMarketing: form.skipMarketing,
    skipRegime: form.skipRegime,
    skipReinvestment: form.skipReinvestment,
  };
}
