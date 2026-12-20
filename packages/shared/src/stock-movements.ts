/** Los tipos de movimiento de stock de un insumo (`StockMovementType` de la API). */
export type StockMovementKind = 'IN' | 'OUT' | 'ADJUSTMENT' | 'WASTE';

/**
 * Cuánto cambió el stock de un insumo con un movimiento: negativo si restó
 * (F27·3). Lo usan el historial del panel y el CSV de movimientos, así los dos
 * muestran el mismo signo.
 *
 * Un consumo de producción (`OUT`) y un desperdicio (`WASTE`) guardan la
 * cantidad en positivo y restan por su tipo; un ingreso (`IN`) suma. Un ajuste
 * (`ADJUSTMENT`) guarda la cantidad con su signo: negativa si restó. Los ajustes
 * guardados antes de F27·3 quedaron sin signo y no hay de dónde sacarlo, así que
 * se muestran como se guardaron.
 */
export function stockMovementDelta(type: StockMovementKind, quantity: number): number {
  switch (type) {
    case 'OUT':
    case 'WASTE':
      return -Math.abs(quantity);
    case 'IN':
      return Math.abs(quantity);
    case 'ADJUSTMENT':
      return quantity;
  }
}
