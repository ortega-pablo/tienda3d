import type { QuoteItemPreviewDto } from './types/quotes';

/**
 * Junta las vistas previas de los ítems que arma la cotización a medida (uno por
 * grupo) en la del total que muestra el formulario antes de guardar (F27·2).
 *
 * Suma los montos y conserva las advertencias de todos los ítems, sin repetir
 * las que se repiten entre grupos. Las tandas y los sueltos de un llavero
 * personalizado quedan solo si hay un ítem: no se suman entre renglones, y el
 * cotizador de llaveros arma siempre uno solo.
 */
export function combineItemPreviews(previews: QuoteItemPreviewDto[]): QuoteItemPreviewDto {
  const sum = (field: 'unitCost' | 'unitPrice' | 'unitProfit' | 'lineTotal' | 'designSurcharge') =>
    previews.reduce((acc, p) => acc + p[field], 0);
  const keychain = previews.length === 1 ? previews[0]?.keychain : undefined;
  return {
    unitCost: sum('unitCost'),
    unitPrice: sum('unitPrice'),
    unitProfit: sum('unitProfit'),
    lineTotal: sum('lineTotal'),
    designSurcharge: sum('designSurcharge'),
    warnings: [...new Set(previews.flatMap((p) => p.warnings))],
    ...(keychain ? { keychain } : {}),
  };
}
