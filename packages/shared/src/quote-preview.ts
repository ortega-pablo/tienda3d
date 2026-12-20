import type { QuoteItemPreviewDto } from './types/quotes';

/**
 * Junta las vistas previas de los ítems que arma la cotización a medida (uno por
 * grupo) en la del total que muestra el formulario antes de guardar (F27·2).
 *
 * Suma los montos y conserva las advertencias de todos los ítems, sin repetir
 * las que se repiten entre grupos. Las tandas y los sueltos de un llavero
 * personalizado quedan solo si hay un ítem: no se suman entre renglones, y el
 * cotizador de llaveros arma siempre uno solo. El costo y la ganancia se suman
 * solo si llegan en todos los ítems.
 */
export function combineItemPreviews(previews: QuoteItemPreviewDto[]): QuoteItemPreviewDto {
  const sum = (field: 'unitPrice' | 'lineTotal' | 'designSurcharge') =>
    previews.reduce((acc, p) => acc + p[field], 0);
  // Sin "Ver costos y márgenes" (F25·7) el costo y la ganancia no llegan: si falta
  // en algún ítem, tampoco hay total.
  const sumKnown = (field: 'unitCost' | 'unitProfit') =>
    previews.every((p) => p[field] != null)
      ? previews.reduce((acc, p) => acc + (p[field] ?? 0), 0)
      : undefined;
  const keychain = previews.length === 1 ? previews[0]?.keychain : undefined;
  const unitCost = sumKnown('unitCost');
  const unitProfit = sumKnown('unitProfit');
  return {
    ...(unitCost != null ? { unitCost } : {}),
    unitPrice: sum('unitPrice'),
    ...(unitProfit != null ? { unitProfit } : {}),
    lineTotal: sum('lineTotal'),
    designSurcharge: sum('designSurcharge'),
    warnings: [...new Set(previews.flatMap((p) => p.warnings))],
    ...(keychain ? { keychain } : {}),
  };
}
