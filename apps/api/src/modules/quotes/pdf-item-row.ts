import type { QuoteDto } from './quotes.types';

/** Lo que el PDF muestra de un ítem: el texto y los montos, sin layout. */
export interface PdfItemRow {
  description: string;
  quantity: string;
  /** null: el renglón va sin precio unitario (llaveros personalizados, F24·2). */
  unitPrice: number | null;
  /** Subtotal sin el cargo de diseño, que va en su propia sub-fila. */
  subtotal: number;
  /** Piezas e insumos, sin precios. Vacío si no se muestran. */
  components: string[];
  batchNote: string | null;
  designSurcharge: number;
}

interface AdhocPayloadView {
  pieces?: Array<{ name?: string; filamentName?: string }>;
  materials?: Array<{ quantity?: number; materialName?: string }>;
  designSurcharge?: number;
  templateKind?: string;
  batchSize?: number;
  batches?: number;
  pricingBase?: 'INDIVIDUAL' | 'BATCH';
}

export function fmtQty(n: number): string {
  return Number.isInteger(n) ? n.toString() : n.toFixed(2);
}

/**
 * El renglón del PDF de un ítem de cotización.
 *
 * Un llavero personalizado por tandas y sueltos (F24·1, payload con `batches`) es
 * un solo renglón con la cantidad y el total: el precio unitario sería un promedio
 * entre tandas y sueltos, y el desglose queda para el admin. Las cotizaciones de
 * llaveros anteriores (con `pricingBase`) se siguen mostrando como se emitieron.
 */
export function pdfItemRow(item: QuoteDto['items'][number]): PdfItemRow {
  const payload = (item.adhocPayload ?? null) as AdhocPayloadView | null;
  const designSurcharge =
    payload && typeof payload.designSurcharge === 'number' ? payload.designSurcharge : 0;
  const base = {
    description: item.description,
    quantity: fmtQty(item.quantity),
    subtotal: item.lineTotal - designSurcharge,
    designSurcharge,
  };

  const isKeychain = payload?.templateKind === 'KEYCHAIN';
  if (isKeychain && typeof payload.batches === 'number') {
    return { ...base, unitPrice: null, components: [], batchNote: null };
  }

  // La nota de tanda de las cotizaciones viejas solo aplica cuando el precio se
  // calculó con la base de placa (escalas 5+).
  const batchNote =
    isKeychain &&
    payload.pricingBase === 'BATCH' &&
    typeof payload.batchSize === 'number' &&
    payload.batchSize > 1
      ? `Precio en base a la tanda (placa de ${payload.batchSize} unidades)`
      : null;
  // Itemizado solo con 2+ componentes: uno solo ya lo identifica la descripción.
  const components = componentList(payload);
  return {
    ...base,
    unitPrice: item.unitPrice,
    components: components.length >= 2 ? components : [],
    batchNote,
  };
}

/**
 * Piezas ("{nombre} ({filamento})") y después insumos ("{cantidad} × {nombre}"),
 * sin precios: solo dicen de qué se compone el grupo.
 */
function componentList(payload: AdhocPayloadView | null): string[] {
  if (!payload) return [];
  const lines: string[] = [];
  for (const p of payload.pieces ?? []) {
    const name = p.name?.trim() || 'Pieza';
    lines.push(p.filamentName ? `${name} (${p.filamentName})` : name);
  }
  for (const m of payload.materials ?? []) {
    const name = m.materialName?.trim() || 'Insumo';
    const qty = typeof m.quantity === 'number' ? m.quantity : 1;
    lines.push(`${fmtQty(qty)} × ${name}`);
  }
  return lines;
}
