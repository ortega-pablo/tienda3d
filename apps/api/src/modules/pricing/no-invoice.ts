import { ChannelKind, type Prisma } from '@prisma/client';

/**
 * El canal sin factura es el de tipo `CASH` (Efectivo, el "Contado S/F" de
 * antes): el motor no le aplica régimen porque no se factura. Cotizar con él y
 * ver sus precios pide "Ver precios sin factura" (`NO_INVOICE_PERMISSION`,
 * F25·3, D27).
 */
export const NO_INVOICE_CHANNEL_KIND = ChannelKind.CASH;

/**
 * Las cotizaciones que ve quien no tiene el permiso: todas menos las del canal
 * sin factura. Con el permiso, todas.
 */
export function visibleQuotes(noInvoice: boolean): Prisma.QuoteWhereInput {
  if (noInvoice) return {};
  return {
    OR: [{ channelId: null }, { channel: { kind: { not: NO_INVOICE_CHANNEL_KIND } } }],
  };
}

/** Los precios de un producto sin los del canal sin factura. */
export function withoutNoInvoicePrices<T extends { channels: Array<{ channelKind: ChannelKind }> }>(
  prices: T,
): T {
  return {
    ...prices,
    channels: prices.channels.filter((c) => c.channelKind !== NO_INVOICE_CHANNEL_KIND),
  };
}
