import { SetMetadata } from '@nestjs/common';

export const PERMISSIONS_KEY = 'requiredPermissions';

/**
 * Restrict an endpoint to roles that have ALL of the given permission keys.
 * Example: @Permissions('product:write')
 */
export const Permissions = (...keys: string[]): MethodDecorator & ClassDecorator =>
  SetMetadata(PERMISSIONS_KEY, keys);

/**
 * "Ver costos y márgenes" (F25·2, D26): el desglose de cada cotización y el
 * markup y la ganancia del catálogo de un cliente. No cierra una ruta entera:
 * los controllers lo miran para decidir qué devuelven. De entrada lo tiene
 * solo el admin.
 */
export const MARGINS_PERMISSION = 'pricing:margins:read';

/**
 * "Ver precios sin factura" (F25·3, D27): cotizar con el canal sin factura
 * (Efectivo) y ver sus precios, en las cotizaciones, los precios del producto y
 * el catálogo de un cliente. Como el de costos y márgenes, no cierra una ruta
 * entera: los controllers lo miran. De entrada lo tiene solo el admin.
 */
export const NO_INVOICE_PERMISSION = 'pricing:no-invoice:read';
