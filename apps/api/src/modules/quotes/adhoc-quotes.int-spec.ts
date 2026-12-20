import type { TestingModule } from '@nestjs/testing';
import {
  quoteCreateSchema,
  type AdhocItemPayload,
  type QuoteItemPricingBreakdown,
} from '@tienda3d/shared';
import { PrismaService } from '@/common/prisma/prisma.service';
import { QuotesService } from './quotes.service';
import { bootTestApp, seedFixtures, truncateAll, type Fixtures } from '../../../test/harness';

/**
 * F27·1 y F27·12 (D34, D47): un servicio se cotiza sin piezas. Un grupo de la
 * cotización a medida puede no tener piezas si tiene insumos, un cargo de diseño o
 * solo minutos de armado o de gestión, y se calcula con la misma fórmula que cualquier
 * grupo: el markup de la cotización a medida (60 % en los fixtures) va sobre el precio
 * de fabricación, que incluye la mano de obra; los insumos suman con su
 * reabastecimiento y el diseño es un cargo único sin markup.
 *
 * Con los fixtures, Venta Directa divide por 1 − 6,5 % − 4 % = 0,895 y redondea a $50.
 */
describe('[int] Cotización a medida sin piezas', () => {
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
  });

  const payload = (over: Partial<AdhocItemPayload> = {}): AdhocItemPayload => ({
    pieces: [],
    materials: [],
    assemblyMinutes: 0,
    managementMinutes: 0,
    designMinutes: 0,
    ...over,
  });

  /** Guarda la cotización pasando antes por el contrato de la API, y lee sus ítems. */
  const createAndRead = async (items: unknown[]) => {
    const body = quoteCreateSchema.parse({
      customerName: 'Cliente test',
      channelId: fx.channelId,
      items,
    });
    const quote = await quotes.create(
      { ...body, customerName: body.customerName ?? '' },
      fx.userId,
    );
    const rows = await prisma.quoteItem.findMany({
      where: { quoteId: quote.id },
      orderBy: { description: 'asc' },
    });
    return { quote, rows };
  };
  const breakdownOf = (row: { pricingBreakdown: unknown }) =>
    row.pricingBreakdown as QuoteItemPricingBreakdown;

  it('un grupo con solo diseño y otro con solo insumos se guardan con su precio', async () => {
    const { quote, rows } = await createAndRead([
      {
        type: 'ADHOC',
        description: 'A · Diseño del modelo',
        quantity: 1,
        payload: payload({ designMinutes: 90 }),
      },
      {
        type: 'ADHOC',
        description: 'B · Anillas sueltas',
        quantity: 3,
        payload: payload({ materials: [{ materialId: fx.materialId, quantity: 4 }] }),
      },
    ]);
    const [design, materials] = rows;

    // Diseño: 1,5 h × $7.500 = $11.250 → / 0,895 = $12.569,83 → $12.600. Sin markup.
    expect(Number(design!.unitPrice)).toBe(0);
    expect(Number(design!.lineTotal)).toBe(12_600);
    expect((design!.adhocPayload as unknown as AdhocItemPayload).designSurcharge).toBe(12_600);
    expect((design!.adhocPayload as unknown as AdhocItemPayload).pieces).toEqual([]);
    expect(breakdownOf(design!).price!.markupPct).toBe(60);

    // Insumos: 4 × $50 + 15 % de reabastecimiento = $230 → / 0,895 = $256,98 → $300.
    expect(Number(materials!.unitCost)).toBeCloseTo(230, 2);
    expect(Number(materials!.unitPrice)).toBe(300);
    expect(Number(materials!.unitProfit)).toBe(0);
    expect(Number(materials!.lineTotal)).toBe(900);
    expect(breakdownOf(materials!).price!.markupPct).toBe(60);

    expect(quote.total).toBe(13_500);

    // "Calcular precio" del formulario da lo mismo que se guarda.
    const preview = await quotes.previewItem(
      {
        type: 'ADHOC',
        description: 'Diseño del modelo',
        quantity: 1,
        payload: payload({ designMinutes: 90 }),
      },
      fx.channelId,
    );
    expect(preview).toMatchObject({ unitPrice: 0, lineTotal: 12_600, designSurcharge: 12_600 });
  });

  it('sin piezas, el markup de la cotización a medida va sobre la mano de obra', async () => {
    const { rows } = await createAndRead([
      {
        type: 'ADHOC',
        description: 'Reparación',
        quantity: 1,
        payload: payload({
          materials: [{ materialId: fx.materialId, quantity: 2 }],
          assemblyMinutes: 30,
        }),
      },
    ]);
    const [repair] = rows;

    // Fabricación: 0,5 h × $5.000 × 1,05 (markup de mano de obra) = $2.625, × 1,15
    // (contingencia y reinversión) = $3.018,75. Ganancia: 60 % = $1.811,25.
    // Precio: ($3.018,75 + $1.811,25 + $115 de insumos) / 0,895 = $5.525,14 → $5.550.
    expect(Number(repair!.unitProfit)).toBeCloseTo(1_811.25, 2);
    expect(Number(repair!.unitCost)).toBeCloseTo(3_133.75, 2);
    expect(Number(repair!.unitPrice)).toBe(5_550);
    expect(breakdownOf(repair!).price!.markupPct).toBe(60);
  });

  it('un grupo con solo minutos de mano de obra se guarda: el valor hora por los minutos, más el markup', async () => {
    const { quote, rows } = await createAndRead([
      {
        type: 'ADHOC',
        description: 'A · Armado de kits',
        quantity: 2,
        payload: payload({ assemblyMinutes: 45, managementMinutes: 15 }),
      },
      {
        type: 'ADHOC',
        description: 'B · Gestión del envío',
        quantity: 1,
        payload: payload({ managementMinutes: 30 }),
      },
    ]);
    const [assembly, management] = rows;

    // Armado: 45 + 15 min = 1 h × $5.000 = $5.000, × 1,05 (markup de mano de obra) =
    // $5.250, × 1,15 (contingencia y reinversión) = $6.037,50. Ganancia: 60 % = $3.622,50.
    // Precio: ($6.037,50 + $3.622,50) / 0,895 = $10.793,30 → $10.800.
    expect(Number(assembly!.unitCost)).toBeCloseTo(6_037.5, 2);
    expect(Number(assembly!.unitProfit)).toBeCloseTo(3_622.5, 2);
    expect(Number(assembly!.unitPrice)).toBe(10_800);
    expect(Number(assembly!.lineTotal)).toBe(21_600);
    expect(breakdownOf(assembly!).price!.markupPct).toBe(60);
    expect(breakdownOf(assembly!).cost.labor).toMatchObject({ minutes: 60, total: 5_250 });
    const assemblyPayload = assembly!.adhocPayload as unknown as AdhocItemPayload;
    expect(assemblyPayload).toMatchObject({
      pieces: [],
      materials: [],
      assemblyMinutes: 45,
      managementMinutes: 15,
      designSurcharge: 0,
    });

    // Gestión: 0,5 h × $5.000 × 1,05 = $2.625, × 1,15 = $3.018,75. Ganancia: $1.811,25.
    // Precio: ($3.018,75 + $1.811,25) / 0,895 = $5.396,65 → $5.400.
    expect(Number(management!.unitCost)).toBeCloseTo(3_018.75, 2);
    expect(Number(management!.unitProfit)).toBeCloseTo(1_811.25, 2);
    expect(Number(management!.unitPrice)).toBe(5_400);
    expect(Number(management!.lineTotal)).toBe(5_400);

    expect(quote.total).toBe(27_000);

    // "Calcular precio" del formulario da lo mismo que se guarda.
    const preview = await quotes.previewItem(
      {
        type: 'ADHOC',
        description: 'Armado de kits',
        quantity: 2,
        payload: payload({ assemblyMinutes: 45, managementMinutes: 15 }),
      },
      fx.channelId,
    );
    expect(preview).toMatchObject({ unitPrice: 10_800, lineTotal: 21_600, designSurcharge: 0 });
  });
});
