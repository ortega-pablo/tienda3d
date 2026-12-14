/**
 * Un pedido de llaveros personalizados se arma con tandas completas y sueltos
 * (F24·1, D24): 37 llaveros con tandas de 5 son 7 tandas y 2 sueltos. Las tandas
 * se cobran al precio de tanda y los sueltos al precio de un llavero individual.
 */
export interface KeychainLot {
  batches: number;
  loose: number;
}

export function splitKeychainLot(quantity: number, batchSize: number): KeychainLot {
  const size = Math.max(1, Math.floor(batchSize));
  return { batches: Math.floor(quantity / size), loose: quantity % size };
}

/** Lo que vale el lote: las tandas al precio de tanda y los sueltos al individual. */
export function keychainLotTotal(
  lot: KeychainLot,
  batchPrice: number,
  individualPrice: number,
): number {
  return lot.batches * batchPrice + lot.loose * individualPrice;
}
