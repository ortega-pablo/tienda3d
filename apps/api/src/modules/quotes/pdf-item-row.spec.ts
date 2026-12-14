import { pdfItemRow } from './pdf-item-row';
import type { QuoteDto } from './quotes.types';

type Item = QuoteDto['items'][number];

function item(overrides: Partial<Item>): Item {
  return {
    id: 'i1',
    productId: null,
    description: 'Ítem',
    quantity: 1,
    unitCost: 0,
    unitPrice: 0,
    unitProfit: 0,
    lineTotal: 0,
    adhocPayload: null,
    ...overrides,
  } as Item;
}

const pieces = [
  { name: 'Placa', grams: 35, printMinutes: 116, filamentName: 'PLA Negro' },
  { name: 'Logo', grams: 2, printMinutes: 10, filamentName: 'PLA Blanco' },
];
const materials = [{ materialId: 'm1', quantity: 1, materialName: 'Argolla' }];

describe('pdfItemRow', () => {
  it('un llavero personalizado por tandas es un renglón sin precio unitario ni componentes', () => {
    const row = pdfItemRow(
      item({
        description: 'Llaveros personalizados',
        quantity: 37,
        unitPrice: 1770.27,
        lineTotal: 65500 + 3000,
        adhocPayload: {
          templateKind: 'KEYCHAIN',
          batchSize: 5,
          batches: 7,
          loose: 2,
          pieces,
          individualPieces: [pieces[1]],
          materials,
          designMinutes: 60,
          designSurcharge: 3000,
          assemblyMinutes: 2,
          managementMinutes: 1,
        } as unknown as Item['adhocPayload'],
      }),
    );
    expect(row).toEqual({
      description: 'Llaveros personalizados',
      quantity: '37',
      unitPrice: null,
      subtotal: 65500,
      components: [],
      batchNote: null,
      designSurcharge: 3000,
    });
  });

  it('una cotización de llaveros anterior conserva su precio unitario y la nota de tanda', () => {
    const row = pdfItemRow(
      item({
        quantity: 10,
        unitPrice: 2700,
        lineTotal: 27000,
        adhocPayload: {
          templateKind: 'KEYCHAIN',
          batchSize: 5,
          pricingBase: 'BATCH',
          pieces,
          materials,
        } as unknown as Item['adhocPayload'],
      }),
    );
    expect(row.unitPrice).toBe(2700);
    expect(row.batchNote).toBe('Precio en base a la tanda (placa de 5 unidades)');
    expect(row.components).toEqual(['Placa (PLA Negro)', 'Logo (PLA Blanco)', '1 × Argolla']);
  });

  it('una pieza a medida muestra precio unitario y sus componentes', () => {
    const row = pdfItemRow(
      item({
        quantity: 2.5,
        unitPrice: 1000,
        lineTotal: 2500,
        adhocPayload: { pieces, materials: [] } as unknown as Item['adhocPayload'],
      }),
    );
    expect(row).toMatchObject({
      quantity: '2.50',
      unitPrice: 1000,
      subtotal: 2500,
      components: ['Placa (PLA Negro)', 'Logo (PLA Blanco)'],
      batchNote: null,
      designSurcharge: 0,
    });
  });

  it('un solo componente no se itemiza', () => {
    const row = pdfItemRow(
      item({
        adhocPayload: { pieces: [pieces[0]], materials: [] } as unknown as Item['adhocPayload'],
      }),
    );
    expect(row.components).toEqual([]);
  });

  it('un producto del catálogo no trae componentes', () => {
    const row = pdfItemRow(item({ productId: 'p1', unitPrice: 500, quantity: 3, lineTotal: 1500 }));
    expect(row).toMatchObject({ unitPrice: 500, subtotal: 1500, components: [], batchNote: null });
  });
});
