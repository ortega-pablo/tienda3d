import { BadRequestException } from '@nestjs/common';
import type { TestingModule } from '@nestjs/testing';
import type { AdhocItemPayload, QuoteItemPricingBreakdown } from '@tienda3d/shared';
import { PrismaService } from '@/common/prisma/prisma.service';
import { PdfService } from './pdf.service';
import { pdfItemRow } from './pdf-item-row';
import { QuotesService } from './quotes.service';
import { bootTestApp, seedFixtures, truncateAll, type Fixtures } from '../../../test/harness';

/**
 * F24·1 (D24): la cotización de llaveros personalizados cobra las tandas completas
 * al precio de tanda de la escala de la cantidad total y el resto al precio de un
 * llavero suelto, con el markup de 1-4.
 */
describe('[int] Llaveros personalizados por tandas y sueltos', () => {
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  let quotes: QuotesService;
  let close: () => Promise<void>;
  let fx: Fixtures;

  beforeAll(async () => {
    ({ moduleRef, prisma, close } = await bootTestApp());
    quotes = moduleRef.get(QuotesService);
  });

  afterAll(async () => {
    await close();
  });

  beforeEach(async () => {
    await truncateAll(prisma);
    fx = await seedFixtures(prisma);
    await prisma.keychainScaleTier.createMany({
      data: [
        { minQty: 1, maxQty: 4, markupPct: 80, sortOrder: 1 },
        { minQty: 5, maxQty: 24, markupPct: 50, sortOrder: 2 },
        { minQty: 25, maxQty: 49, markupPct: 45, sortOrder: 3 },
        { minQty: 50, maxQty: 99, markupPct: 40, sortOrder: 4 },
        { minQty: 100, maxQty: null, markupPct: 35, sortOrder: 5 },
      ],
    });
  });

  /** El llavero de la R-2026-0011: tanda de 15 g y 75 min, unidad de 5 g y 35 min. */
  const payload = (): AdhocItemPayload => ({
    pieces: [{ name: 'Placa', grams: 15, printMinutes: 75, filamentId: fx.filamentId }],
    individualPieces: [{ name: 'Llavero', grams: 5, printMinutes: 35, filamentId: fx.filamentId }],
    materials: [{ materialId: fx.materialId, quantity: 1 }],
    assemblyMinutes: 2,
    managementMinutes: 2,
    templateKind: 'KEYCHAIN',
  });
  const preview = (quantity: number, p: AdhocItemPayload = payload()) =>
    quotes.previewItem(
      { type: 'ADHOC', description: 'Llaveros personalizados', quantity, payload: p },
      fx.channelId,
    );
  const matrix = () => quotes.keychainMatrix({ channelId: fx.channelId, payload: payload() });

  it('37 llaveros: 7 tandas de 25-49 y 2 sueltos al precio individual', async () => {
    const m = await matrix();
    const tanda = m.tiers.find((t) => t.minQty === 25)!.batchPrice!;
    const p = await preview(37);

    expect(p.keychain).toMatchObject({ batches: 7, loose: 2, scaleLabel: '25-49' });
    expect(p.keychain!.batchPrice).toBe(tanda);
    expect(p.keychain!.individualPrice).toBe(m.individualPrice);
    expect(p.lineTotal).toBe(7 * tanda + 2 * m.individualPrice);
    // Precio de tanda y de llavero suelto, redondeados a $50 cada uno.
    expect(tanda % 50).toBe(0);
    expect(m.individualPrice % 50).toBe(0);
  });

  it('de 1 a 4 todos van sueltos; 50 son 10 tandas de 50-99', async () => {
    const m = await matrix();
    const cuatro = await preview(4);
    expect(cuatro.keychain).toMatchObject({ batches: 0, loose: 4, batchPrice: null });
    expect(cuatro.lineTotal).toBe(4 * m.individualPrice);

    const cincuenta = await preview(50);
    expect(cincuenta.keychain).toMatchObject({ batches: 10, loose: 0, scaleLabel: '50-99' });
    expect(cincuenta.lineTotal).toBe(10 * m.tiers.find((t) => t.minQty === 50)!.batchPrice!);
  });

  it('la tabla da el llavero suelto y una tanda por escala desde 5', async () => {
    const m = await matrix();
    expect(m.batchSize).toBe(5);
    expect(m.tiers.map((t) => t.batchPrice === null)).toEqual([true, false, false, false, false]);
    // A más cantidad, menos markup: la tanda no sube.
    const tandas = m.tiers.slice(1).map((t) => t.batchPrice!);
    expect([...tandas].sort((a, b) => b - a)).toEqual(tandas);
  });

  it('la tanda lleva la placa entera e insumos, armado y gestión por cada llavero', async () => {
    const quote = await quotes.create(
      {
        customerName: 'Cliente test',
        channelId: fx.channelId,
        items: [
          {
            type: 'ADHOC',
            description: 'Llaveros personalizados',
            quantity: 37,
            payload: { ...payload(), designMinutes: 30 },
          },
        ],
      },
      fx.userId,
    );
    const items = await prisma.quoteItem.findMany({ where: { quoteId: quote.id } });
    expect(items).toHaveLength(1);
    const [item] = items;
    const breakdown = item!.pricingBreakdown as unknown as QuoteItemPricingBreakdown;
    const kc = breakdown.keychain!;
    expect(kc).toMatchObject({ batchSize: 5, batches: 7, loose: 2, individualMarkupPct: 80 });
    expect(kc.batch!.cost.labor.minutes).toBe(20);
    expect(kc.batch!.cost.materials.items[0]!.quantity).toBe(5);
    expect(kc.batch!.cost.filament.items[0]!.grams).toBe(15);
    expect(kc.individual.cost.labor.minutes).toBe(4);

    // Un solo ítem: el total del lote más el diseño, que se cobra una vez.
    const design = (item!.adhocPayload as unknown as AdhocItemPayload).designSurcharge!;
    expect(design).toBeGreaterThan(0);
    expect(Number(item!.lineTotal)).toBe(7 * kc.batchPrice! + 2 * kc.individualPrice + design);
    expect(Number(item!.quantity)).toBe(37);

    // F24·2: el cliente ve un renglón con cantidad y total, sin precio unitario.
    const dto = await quotes.get(quote.id);
    expect(pdfItemRow(dto.items[0]!)).toMatchObject({
      quantity: '37',
      unitPrice: null,
      subtotal: 7 * kc.batchPrice! + 2 * kc.individualPrice,
      components: [],
      batchNote: null,
      designSurcharge: design,
    });
    const pdf = await moduleRef.get(PdfService).generateQuotePdf(dto);
    expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
  });

  it('sin piezas individuales no se cotiza', async () => {
    await expect(preview(37, { ...payload(), individualPieces: [] })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      quotes.keychainMatrix({
        channelId: fx.channelId,
        payload: { ...payload(), individualPieces: undefined },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('desde 5 llaveros hacen falta las piezas de la tanda', async () => {
    await expect(preview(5, { ...payload(), pieces: [] })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect((await preview(4, { ...payload(), pieces: [] })).keychain).toMatchObject({ loose: 4 });
  });
});
