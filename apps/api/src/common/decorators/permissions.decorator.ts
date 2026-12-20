import { SetMetadata } from '@nestjs/common';

export const PERMISSIONS_KEY = 'requiredPermissions';

/**
 * Restrict an endpoint to roles that have ALL of the given permission keys.
 * Example: @Permissions('product:write')
 */
export const Permissions = (...keys: string[]): MethodDecorator & ClassDecorator =>
  SetMetadata(PERMISSIONS_KEY, keys);

/**
 * "Ver costos y márgenes" (F25·2, F25·7 y F25·8, D26): el costo, la ganancia y
 * el markup, donde aparezcan. Casi siempre no cierra una ruta entera: los
 * controllers lo miran para decidir qué devuelven (el detalle y la vista previa
 * de una cotización, los precios de un producto y de un cliente, el catálogo de
 * un cliente, las órdenes de producción, el tablero, las categorías, los
 * parámetros, los equipos, los clientes especiales, los insumos y sus
 * movimientos) y para rechazar con 403 un pedido que cambia uno de esos
 * valores. Cierra las que son todo costo: el costeo de un producto y de una
 * pieza a medida, la hora-máquina, los precios de un insumo y las escalas de
 * las categorías y de los llaveros. De entrada lo tiene solo el admin.
 */
export const MARGINS_PERMISSION = 'pricing:margins:read';

/**
 * "Ver precios sin factura" (F25·3, D27): cotizar con el canal sin factura
 * (Efectivo) y ver sus precios, en las cotizaciones, los precios del producto y
 * el catálogo de un cliente. Como el de costos y márgenes, no cierra una ruta
 * entera: los controllers lo miran. De entrada lo tiene solo el admin.
 */
export const NO_INVOICE_PERMISSION = 'pricing:no-invoice:read';

/**
 * "Habilitar el catálogo en la tienda" (F25·4, D28): abrirle o cerrarle a un
 * cliente su catálogo con precios en la tienda, la casilla "Catálogo en la
 * tienda" de su ficha (`hasPortalAccess`). Es el permiso del portal viejo, con
 * su clave de entonces. Crear o editar un cliente sigue pidiendo
 * `customer:write`; este se mira solo si el pedido cambia la casilla. De entrada
 * lo tiene solo el admin.
 */
export const STORE_CATALOG_PERMISSION = 'customer:portal:manage';

/**
 * "Correr el cierre mensual" (F26·6, D33): correr a mano, desde Clientes, el
 * cierre de los compromisos mensuales (`POST customers/cron/monthly-close`),
 * que puede suspender el mayoreo de un cliente. Hasta acá lo pedía
 * `customer:write`, que tiene también el operador. El cierre automático del
 * día 1 no pasa por la API y sigue igual. De entrada lo tiene solo el admin.
 */
export const MONTHLY_CLOSE_PERMISSION = 'customer:monthly-close';
