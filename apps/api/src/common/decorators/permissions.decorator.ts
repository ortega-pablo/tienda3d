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
