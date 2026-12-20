import type { ChannelPriceBlock, ProductPricesResponse } from './pricing.service';
import type { PriceLine } from './pricing.types';

/**
 * Lo que ve de un precio quien no tiene "Ver costos y márgenes"
 * (`MARGINS_PERMISSION`, F25·7, D26): el precio y lo que se le suma por canal
 * (comisión, impuestos), sin el markup, la ganancia ni el margen.
 */
export type PriceLineWithoutMargins = Omit<
  PriceLine,
  'markupPct' | 'profit' | 'effectiveMarginPct'
>;

export interface ChannelPriceBlockWithoutMargins extends Omit<ChannelPriceBlock, 'base' | 'tiers'> {
  base: PriceLineWithoutMargins | null;
  tiers: Array<{
    tierId: string | null;
    minQty: number;
    maxQty: number | null;
    line: PriceLineWithoutMargins;
  }>;
}

/** Los precios de un producto sin el costo, la ganancia ni el markup. */
export interface ProductPricesWithoutMargins {
  productId: string;
  productName: string;
  channels: ChannelPriceBlockWithoutMargins[];
}

/**
 * Como `withoutMargins` del catálogo de un cliente (F25·2), copian campo por
 * campo lo que se puede ver: un dato interno que se sume a la respuesta no sale
 * por acá sin que alguien lo agregue.
 */
export function lineWithoutMargins(line: PriceLine): PriceLineWithoutMargins {
  return {
    commissionPct: line.commissionPct,
    taxBurdenPct: line.taxBurdenPct,
    denominator: line.denominator,
    finalPrice: line.finalPrice,
    netPrice: line.netPrice,
    missingCommission: line.missingCommission,
    warnings: line.warnings,
  };
}

/**
 * Los precios de un producto (`products/:id/prices`) o de un producto para un
 * cliente (`customers/:id/products/:productId/prices`) sin el costo, la
 * ganancia ni el markup (F25·7).
 */
export function pricesWithoutMargins(prices: ProductPricesResponse): ProductPricesWithoutMargins {
  return {
    productId: prices.productId,
    productName: prices.productName,
    channels: prices.channels.map((c) => ({
      channelId: c.channelId,
      channelName: c.channelName,
      channelSlug: c.channelSlug,
      channelKind: c.channelKind,
      icon: c.icon,
      taxMode: c.taxMode,
      withInvoiceDefault: c.withInvoiceDefault,
      enabled: c.enabled,
      needsConfig: c.needsConfig,
      productCommissionPct: c.productCommissionPct,
      base: c.base ? lineWithoutMargins(c.base) : null,
      tiers: c.tiers.map((t) => ({
        tierId: t.tierId,
        minQty: t.minQty,
        maxQty: t.maxQty,
        line: lineWithoutMargins(t.line),
      })),
    })),
  };
}
