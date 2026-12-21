/**
 * Qué pasó al borrar un insumo, un proveedor, un canal o un cliente (F27·4).
 * Lo que tiene historia no se borra: queda inactivo y se puede reactivar.
 *
 * - `deleted`: no tenía historia y se borró.
 * - `deactivated`: tenía historia (movimientos de stock o una receta, precios
 *   cargados, cotizaciones; un cliente, también pedidos o solicitudes de la
 *   tienda) y quedó
 *   inactivo.
 */
export type RemovalOutcome = 'deleted' | 'deactivated';

/** La respuesta (200) del `DELETE` de esos cuatro, para que el panel avise qué pasó. */
export interface RemovalResultDto {
  outcome: RemovalOutcome;
}
