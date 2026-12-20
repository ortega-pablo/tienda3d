import type { CostingResult } from './costing';
import type { PriceLine } from './pricing';
import type { QuoteStatusValue, QuoteTypeValue } from '../schemas/quotes';

/**
 * DTOs de respuesta de cotizaciones — una sola definición para la API y web.
 *
 * `TDate` existe porque el mismo DTO viaja en dos formas: el backend lo produce
 * con objetos `Date` y por JSON llega al navegador como strings ISO. La API usa
 * `QuoteDto<Date>`; web usa el default `QuoteDto<string>`. Antes web
 * re-declaraba la forma entera a mano y agregar un campo en el backend no
 * producía ningún error del otro lado.
 */
/**
 * Contexto del cálculo de un ítem (además del costo y el PriceLine). Se guarda
 * en el snapshot para que el admin entienda "por qué este precio".
 */
export interface QuoteItemPricingContext {
  /** Base usada para llavero: INDIVIDUAL (escala 1-4) o BATCH (tanda ÷ N, 5+). */
  pricingBase?: 'INDIVIDUAL' | 'BATCH';
  /** Label de la escala de llavero aplicada ("5-24", "100+"). */
  scaleLabel?: string;
  /** Markup de la escala de llavero aplicada. */
  scaleMarkupPct?: number;
  /** Tamaño de la tanda (solo llaveros con base BATCH). */
  batchSize?: number;
  /** Cargo de diseño crudo (pre comisión/régimen) — solo ADHOC con diseño. */
  designRaw?: number;
  /** Cargo de diseño final al cliente (con comisión/régimen/IVA). */
  designSurcharge?: number;
  /** true si el costo se recombinó por flags del cliente (skipMarketing/skipReinvestment). */
  customerAdjusted?: boolean;
  /** fabricationPrice efectivamente usado (difiere de cost.fabricationPrice si customerAdjusted). */
  fabricationPriceUsed?: number;
  /** Paso de redondeo aplicado al precio final (0 = sin redondeo). Informativo. */
  roundingStep?: number;
}

/** Cómo se armó un renglón de llaveros personalizados (F24·1): va en el desglose. */
export interface QuoteItemKeychainBreakdown {
  batchSize: number;
  batches: number;
  loose: number;
  /** Escala de la cantidad total: su markup es el de la tanda. */
  scaleLabel: string;
  scaleMarkupPct: number;
  /** Markup de la escala 1-4: el de los sueltos. */
  individualMarkupPct: number;
  /** Precio de una tanda; null si el pedido no completa ninguna. */
  batchPrice: number | null;
  /** Precio de un llavero suelto. */
  individualPrice: number;
  batch: { cost: CostingResult; price: PriceLine | null } | null;
  individual: { cost: CostingResult; price: PriceLine | null };
}

/**
 * Desglose de cálculo snapshoteado por ítem al crear la cotización. Fiel al
 * precio congelado (no se recalcula). Solo se expone a quien tiene "Ver costos
 * y márgenes" (`pricing:margins:read`, F25·2).
 */
export interface QuoteItemPricingBreakdown {
  cost: CostingResult;
  /** null si la cotización no tiene canal (precio = costo). */
  price: PriceLine | null;
  context: QuoteItemPricingContext;
  /** Solo en llaveros personalizados (F24·1). */
  keychain?: QuoteItemKeychainBreakdown;
}

/** Tandas y sueltos de un renglón de llaveros personalizados (F24·1). */
export interface QuoteItemKeychainLot {
  batchSize: number;
  batches: number;
  loose: number;
  /** Escala de la cantidad total ("25-49"). */
  scaleLabel: string;
  /** Precio de una tanda; null si el pedido no completa ninguna. */
  batchPrice: number | null;
  /** Precio de un llavero suelto. */
  individualPrice: number;
}

/** El precio de un ítem sin guardarlo: la respuesta de `POST /quotes/preview-item`. */
export interface QuoteItemPreviewDto {
  /** El costo y la ganancia llegan solo con "Ver costos y márgenes" (F25·7). */
  unitCost?: number;
  unitPrice: number;
  unitProfit?: number;
  lineTotal: number;
  /** Cargo de diseño con comisión y régimen, aparte del unitario × cantidad. */
  designSurcharge: number;
  /** Advertencias del motor: filamento sin precio vigente, comisión faltante, etc. */
  warnings: string[];
  /** Solo en llaveros personalizados (F24·1). */
  keychain?: QuoteItemKeychainLot;
}

export interface QuoteItemDto {
  id: string;
  productId: string | null;
  description: string;
  quantity: number;
  /** Costo por unidad — snapshot al crear. Solo con "Ver costos y márgenes" (F25·7). */
  unitCost?: number;
  unitPrice: number;
  /**
   * Ganancia de bolsillo por unidad (Logic C v3) — snapshot al crear. Solo con
   * "Ver costos y márgenes" (F25·7).
   */
  unitProfit?: number;
  lineTotal: number;
  adhocPayload: AdhocItemPayload | null;
  /** Desglose de cálculo. null si el usuario no tiene "Ver costos y márgenes"
   *  o si el ítem es previo a esta feature. */
  pricingBreakdown?: QuoteItemPricingBreakdown | null;
  /** Los colores que eligió el cliente en un pedido de la tienda (F21·3). */
  colors?: Array<{ pieceName: string; colorName: string; colorHex: string | null }>;
}

/**
 * Snapshot del profile del cliente al crear la cotización.
 *
 * El backend lo declaraba como `Record<string, unknown>` y web re-declaraba a
 * mano una versión MÁS específica para poder pintar los badges. Al unificar,
 * el typecheck marcó la divergencia: acá quedan tipados los campos que la UI
 * lee, y el índice abierto cubre el resto del snapshot (que se guarda entero
 * para auditoría, no para mostrarse).
 */
export interface CustomerProfileSnapshot {
  name?: string;
  type?: 'STANDARD' | 'WHOLESALE' | 'CONSIGNMENT' | 'SPECIAL';
  skipChannelCommission?: boolean;
  skipMarketing?: boolean;
  skipRegime?: boolean;
  skipReinvestment?: boolean;
  capturedAt?: string;
  [key: string]: unknown;
}

export interface QuoteSummaryDto<TDate = string> {
  id: string;
  code: string;
  type: QuoteTypeValue;
  status: QuoteStatusValue;
  customerName: string;
  channelName: string | null;
  total: number;
  itemCount: number;
  /** Pedido que llegó de la tienda (F21·3). */
  fromStore: boolean;
  createdAt: TDate;
  /**
   * Si la cotización es ADHOC y alguno de sus items tiene
   * `templateKind: 'KEYCHAIN'` en su payload, lo marcamos acá para el
   * panel y filtros. null para PRODUCT y ADHOC libre.
   */
  templateKind: 'KEYCHAIN' | null;
}

export interface QuoteDto<TDate = string> extends QuoteSummaryDto<TDate> {
  customerEmail: string | null;
  customerPhone: string | null;
  customerNotes: string | null;
  /** FK al Customer persistido. null = walk-in (cliente STANDARD ad-hoc). */
  customerId: string | null;
  /** Snapshot del profile aplicado al crear (Fase 4). null si era walk-in. */
  customerProfileSnapshot: CustomerProfileSnapshot | null;
  channelId: string | null;
  withInvoice: boolean;
  subtotal: number;
  discount: number;
  validUntil: TDate | null;
  notes: string | null;
  /** Por qué se rechazó (F28·10); null si no está rechazada o no se dio motivo. */
  rejectionNote: string | null;
  /** Null en un pedido de la tienda: lo mandó el cliente (F21·3). */
  createdById: string | null;
  /**
   * La solicitud de personalización de la que salió (F15·3), o null. Enviarla se
   * la manda al cliente por la tienda (F28·5).
   */
  webQuoteRequestId: string | null;

  items: QuoteItemDto[];
}

export interface AdhocItemPayload {
  pieces: Array<{
    name: string;
    grams: number;
    printMinutes: number;
    filamentId: string;
    filamentName?: string;
  }>;
  /**
   * Solo para llaveros (`templateKind: 'KEYCHAIN'`), y obligatorias (F24·1): piezas
   * para imprimir 1 llavero, la base del precio de los sueltos. `pieces` pasa a ser
   * la TANDA (la placa entera de `batchSize` llaveros).
   */
  individualPieces?: Array<{
    name: string;
    grams: number;
    printMinutes: number;
    filamentId: string;
    filamentName?: string;
  }>;
  materials: Array<{
    materialId: string;
    quantity: number;
    materialName?: string;
  }>;
  assemblyMinutes: number;
  managementMinutes: number;
  /**
   * Tiempo de diseño 3D en minutos. Genera un cargo plano por línea
   * (`designMinutes/60 × design_hour_cost`), no escala con la cantidad.
   * El cargo paga comisión de canal y régimen igual que el resto del precio.
   */
  designMinutes?: number;
  /**
   * Surcharge final en pesos al cliente por el cargo de diseño, ya con
   * comisión + régimen + IVA aplicados. Snapshot al crear la cotización
   * para que el PDF muestre lo que se firmó aunque el global param cambie.
   */
  designSurcharge?: number;
  /**
   * Llavero personalizado (F24·1, D24): las tandas completas se cobran al precio de
   * tanda (la placa entera, más insumos, armado y gestión por cada llavero, con el
   * markup de la escala de la cantidad total) y el resto al precio individual (las
   * `individualPieces`, con el markup de la escala 1-4).
   */
  templateKind?: 'KEYCHAIN';
  /** Llaveros por tanda (snapshot del global param `keychain_batch_size`). */
  batchSize?: number;
  /** Tandas completas y sueltos del pedido (F24·1). Ausentes en las cotizaciones anteriores. */
  batches?: number;
  loose?: number;
  /** Cotizaciones anteriores a F24: la base que se usó, 'INDIVIDUAL' (1-4) o 'BATCH' (5+). */
  pricingBase?: 'INDIVIDUAL' | 'BATCH';
  /**
   * Snapshot del markup aplicado por la escala (informativo / auditoría). En el
   * detalle sale solo con "Ver costos y márgenes" (F25·7).
   */
  appliedMarkupPct?: number;
  /** Label legible de la escala ("5-24", "100+") para el PDF y el detalle. */
  tierLabel?: string;
}

export interface ProductItemInput {
  type: 'PRODUCT';
  productId: string;
  quantity: number;
  description?: string;
}

export interface AdhocItemInput {
  type: 'ADHOC';
  description: string;
  quantity: number;
  payload: AdhocItemPayload;
}

export type QuoteItemInput = ProductItemInput | AdhocItemInput;

export interface QuoteCreateInput {
  /**
   * FK opcional. Si está, los datos textuales se autocompletan desde el
   * `Customer` y el motor aplica su profile (flags + minTierQty + customMarkup).
   * Si no, la cotización es walk-in: `customerName` y compañía son strings libres.
   */
  customerId?: string | null;
  customerName: string;
  customerEmail?: string | null;
  customerPhone?: string | null;
  customerNotes?: string | null;
  channelId: string | null;
  withInvoice?: boolean;
  validUntil?: string | null;
  notes?: string | null;
  discount?: number;
  items: QuoteItemInput[];
}
