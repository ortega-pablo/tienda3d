import type { CustomerProfileSnapshot } from '@tienda3d/shared';
import type { QuotesService } from './quotes.service';
import type { AdhocItemPayload, QuoteDto, QuoteItemDto } from './quotes.types';

/**
 * Lo que ve de una cotización quien no tiene "Ver costos y márgenes"
 * (`MARGINS_PERMISSION`, F25·7, D26): los precios, sin el costo, la ganancia ni
 * el markup. Los renglones se copian campo por campo, como el catálogo de un
 * cliente sin márgenes (F25·2): un dato interno que se sume al renglón no sale
 * por acá sin que alguien lo agregue.
 */
export function quoteWithoutMargins(quote: QuoteDto): QuoteDto {
  return {
    ...quote,
    customerProfileSnapshot: snapshotWithoutMargins(quote.customerProfileSnapshot),
    items: quote.items.map(itemWithoutMargins),
  };
}

function itemWithoutMargins(item: QuoteItemDto): QuoteItemDto {
  return {
    id: item.id,
    productId: item.productId,
    description: item.description,
    quantity: item.quantity,
    unitPrice: item.unitPrice,
    lineTotal: item.lineTotal,
    adhocPayload: item.adhocPayload ? payloadWithoutMargins(item.adhocPayload) : null,
    // Como en F25·2: el desglose llega en null, no ausente.
    pricingBreakdown: null,
    colors: item.colors,
  };
}

/** El llavero de antes de F24 guarda el markup de su escala: no sale. */
function payloadWithoutMargins(payload: AdhocItemPayload): AdhocItemPayload {
  const { appliedMarkupPct: _markup, ...rest } = payload;
  return rest;
}

/**
 * La foto del cliente que guarda la cotización trae sus productos asignados con
 * su markup propio (`customMarkupPct`, clientes especiales): no sale.
 */
function snapshotWithoutMargins(
  snapshot: CustomerProfileSnapshot | null,
): CustomerProfileSnapshot | null {
  if (!snapshot || !Array.isArray(snapshot.productOverrides)) return snapshot;
  return {
    ...snapshot,
    productOverrides: (snapshot.productOverrides as unknown[]).map((override) => {
      if (!override || typeof override !== 'object') return override;
      const { customMarkupPct: _markup, ...rest } = override as Record<string, unknown>;
      return rest;
    }),
  };
}

type ItemPreview = Awaited<ReturnType<QuotesService['previewItem']>>;
export type ItemPreviewWithoutMargins = Omit<ItemPreview, 'unitCost' | 'unitProfit'>;

/** La vista previa de un renglón al cotizar, sin su costo ni su ganancia. */
export function previewWithoutMargins(preview: ItemPreview): ItemPreviewWithoutMargins {
  return {
    unitPrice: preview.unitPrice,
    lineTotal: preview.lineTotal,
    designSurcharge: preview.designSurcharge,
    warnings: preview.warnings,
    ...(preview.keychain ? { keychain: preview.keychain } : {}),
  };
}

type KeychainMatrix = Awaited<ReturnType<QuotesService['keychainMatrix']>>;
export interface KeychainMatrixWithoutMargins extends Omit<KeychainMatrix, 'tiers'> {
  tiers: Array<Omit<KeychainMatrix['tiers'][number], 'markupPct'>>;
}

/** La tabla "Precios por escala" de los llaveros, sin el markup de cada escala. */
export function keychainMatrixWithoutMargins(matrix: KeychainMatrix): KeychainMatrixWithoutMargins {
  return {
    batchSize: matrix.batchSize,
    individualPrice: matrix.individualPrice,
    tiers: matrix.tiers.map((t) => ({
      tierId: t.tierId,
      tierLabel: t.tierLabel,
      minQty: t.minQty,
      maxQty: t.maxQty,
      batchPrice: t.batchPrice,
    })),
    warnings: matrix.warnings,
  };
}
