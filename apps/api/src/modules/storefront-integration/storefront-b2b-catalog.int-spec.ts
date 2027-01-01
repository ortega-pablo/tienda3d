import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ChannelKind, CustomerType, MaterialType, MaterialUnit, TaxMode } from '@prisma/client';
import { HttpExceptionFilter } from '@/common/filters/http-exception.filter';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { generateIntegrationKey } from '@/common/integration-auth/integration-keys';
import { PrismaService } from '@/common/prisma/prisma.service';
import { startOfBusinessMonth } from '@/common/utils/date';
import { AppModule } from '@/app.module';
import { CustomerCatalogPdfService } from '@/modules/customers/customer-catalog-pdf.service';
import { CustomerCatalogService } from '@/modules/customers/customer-catalog.service';
import { CustomerPricingService } from '@/modules/customers/customer-pricing.service';
import { WebProductsService } from '@/modules/web-catalog/web-products.service';
import { listenForTests, seedFixtures, truncateAll, type Fixtures } from '../../../test/harness';
import { integrationCall } from '../../../test/integration-client';

/**
 * F21·1: el sistema le entrega a la tienda el catálogo de cada cliente B2B. Lo
 * que importa acá: nunca salen márgenes ni ganancias, y sin vínculo o sin la
 * casilla no sale nada.
 */
describe('[int] Catálogo B2B para la tienda', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let fx: Fixtures;
  let key: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ rawBody: true });
    app.useGlobalGuards(new JwtAuthGuard(app.get(Reflector)));
    app.useGlobalFilters(new HttpExceptionFilter());
    await listenForTests(app);
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  const newKey = async (scopes: string[]) => {
    const generated = generateIntegrationKey();
    await prisma.integrationClient.create({
      data: {
        name: `sitio-${generated.prefix}`,
        keyHash: generated.hash,
        keyPrefix: generated.prefix,
        scopes,
      },
    });
    return generated.key;
  };

  beforeEach(async () => {
    await truncateAll(prisma);
    await prisma.integrationClient.deleteMany();
    fx = await seedFixtures(prisma);
    // El canal de los fixtures hace de Venta Directa: el catálogo de la tienda sale solo de él (F28·12).
    await prisma.channel.update({ where: { id: fx.channelId }, data: { slug: 'directa' } });
    key = await newKey(['b2b:read']);
    // Escala de la categoría: de 1 a 9, 100 %; de 10 en adelante, 50 %.
    await prisma.categoryPriceTier.createMany({
      data: [
        {
          categoryId: fx.categoryId,
          channelId: fx.channelId,
          minQty: 1,
          maxQty: 9,
          markupPct: 100,
        },
        {
          categoryId: fx.categoryId,
          channelId: fx.channelId,
          minQty: 10,
          maxQty: null,
          markupPct: 50,
        },
      ],
    });
  });

  const wholesaler = (over: { hasPortalAccess?: boolean; type?: CustomerType } = {}) =>
    prisma.customer.create({
      data: {
        name: 'Regalería Sur',
        type: over.type ?? CustomerType.WHOLESALE,
        email: 'compras@regaleria.example.com',
        externalId: 'web-regaleria',
        hasPortalAccess: over.hasPortalAccess ?? true,
      },
    });

  const commit = (customerId: string, over: { isWholesaleSuspended?: boolean } = {}) =>
    prisma.customerCategoryCommitment.create({
      data: {
        customerId,
        categoryId: fx.categoryId,
        minTierQty: 10,
        monthlyCommitmentQty: 20,
        ...over,
      },
    });

  const get = (externalId: string, auth = key, suffix = 'catalog') =>
    integrationCall(app, 'GET', `/integrations/storefront/v1/customers/${externalId}/${suffix}`, {
      key: auth,
    });

  it('trae lo que puede comprar, con precios, colores, foto y el compromiso del mes', async () => {
    const customer = await wholesaler();
    await commit(customer.id);
    await prisma.customerMonthlyVolume.create({
      data: {
        customerId: customer.id,
        categoryId: fx.categoryId,
        monthStart: startOfBusinessMonth(new Date()),
        unitsSold: 12,
      },
    });
    const negro = await prisma.material.create({
      data: {
        name: 'PLA Negro',
        color: 'Negro',
        colorHex: '#111111',
        type: MaterialType.FILAMENT,
        unit: MaterialUnit.KG,
        parentId: fx.filamentId,
      },
    });
    const pub = await app.get(WebProductsService).create(
      {
        name: 'Lámpara',
        description: 'Lámpara de mesa.',
        members: [{ productId: fx.productId, valueLabel: '280' }],
      },
      fx.userId,
    );
    await prisma.webImage.create({
      data: { webProductId: pub.id, path: 'catalog/x.webp', width: 10, height: 10 },
    });

    expect((await get('web-regaleria', key, 'catalog-access').expect(200)).body).toEqual({
      enabled: true,
    });
    const res = await get('web-regaleria').expect(200);
    expect(res.body).toMatchObject({
      customerName: 'Regalería Sur',
      customerType: 'WHOLESALE',
      commitments: [{ categoryName: 'Cat test', committedQty: 20, soldQty: 12, suspended: false }],
    });
    expect(res.body.products).toHaveLength(1);
    const [product] = res.body.products;
    expect(product).toMatchObject({
      productId: fx.productId,
      sku: 'PTK-TEST-000001',
      categoryName: 'Cat test',
      imagePath: 'catalog/x.webp',
      pieces: [
        {
          name: 'Cuerpo',
          colors: [{ id: negro.id, name: 'Negro', hex: '#111111' }],
        },
      ],
    });
    expect(product.tiers.length).toBeGreaterThan(0);
    expect(product.tiers[0].unitPriceCents).toEqual(expect.any(Number));
  });

  it('nunca trae márgenes ni ganancias', async () => {
    const customer = await wholesaler();
    await commit(customer.id);
    const res = await get('web-regaleria').expect(200);
    const json = JSON.stringify(res.body);
    expect(res.body.products).toHaveLength(1);
    for (const internal of ['markupPct', 'profit', 'baseProfit', 'marginPct', 'cost']) {
      expect(json).not.toContain(internal);
    }
    expect(json).not.toContain(customer.id);
  });

  it('un mayorista suspendido en la categoría la ve sin el piso de escala', async () => {
    const customer = await wholesaler();
    const commitment = await commit(customer.id);
    const conPiso = (await get('web-regaleria').expect(200)).body.products[0].tiers;

    await prisma.customerCategoryCommitment.update({
      where: { id: commitment.id },
      data: { isWholesaleSuspended: true },
    });
    const res = await get('web-regaleria').expect(200);
    expect(res.body.commitments[0].suspended).toBe(true);
    // Con el piso, una unidad paga como diez; suspendido, paga la escala de una.
    const sinPiso = res.body.products[0].tiers;
    expect(sinPiso[0].unitPriceCents).toBeGreaterThan(conPiso[0].unitPriceCents);
  });

  it('sin la casilla, sin vínculo o con un cliente estándar, 404', async () => {
    await wholesaler({ hasPortalAccess: false });
    await get('web-regaleria').expect(404);
    await get('web-regaleria', key, 'catalog.pdf').expect(404);
    await get('otra-cuenta').expect(404);
    expect((await get('web-regaleria', key, 'catalog-access').expect(200)).body).toEqual({
      enabled: false,
    });

    await prisma.customer.deleteMany();
    await wholesaler({ type: CustomerType.STANDARD });
    await get('web-regaleria').expect(404);
  });

  it('el PDF sale sin las columnas internas', async () => {
    const customer = await wholesaler();
    await commit(customer.id);
    const res = await get('web-regaleria', key, 'catalog.pdf')
      .buffer(true)
      .parse((r, done) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => done(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(res.headers['content-type']).toMatch(/application\/pdf/);
    expect((res.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
  });

  describe('un producto sin precio de Venta Directa (F28·12, D46)', () => {
    interface StoreProduct {
      productId: string;
      name: string;
      tiers: Array<{ unitPriceCents: number }>;
      basePriceCents: number | null;
    }
    const channel = (name: string, slug: string, kind: ChannelKind) =>
      prisma.channel.create({
        data: { name, slug, kind, taxMode: TaxMode.SIMPLE, commissionPct: 0, unifiedRegimePct: 4 },
      });
    const productOn = (name: string, sku: string, channelIds: string[]) =>
      prisma.product.create({
        data: {
          name,
          sku,
          categoryId: fx.categoryId,
          assemblyMinutes: 6,
          managementMinutes: 4,
          marketingMonthly: 0,
          estimatedUnitsMonth: 1,
          pieces: {
            create: [
              { name: 'Cuerpo', grams: 30, printMinutes: 60, defaultFilamentId: fx.filamentId },
            ],
          },
          channels: { create: channelIds.map((channelId) => ({ channelId, isEnabled: true })) },
        },
      });
    /** Los precios de un producto en un canal, en centavos, como los calcula el panel. */
    const centsOn = async (customerId: string, productId: string, channelId: string) => {
      const prices = await app
        .get(CustomerPricingService)
        .forCustomerProduct(customerId, productId);
      const block = prices.channels.find((c) => c.channelId === channelId)!;
      return [
        ...(block.base ? [block.base.finalPrice] : []),
        ...block.tiers.map((t) => t.line.finalPrice),
      ]
        .map((pesos) => Math.round(pesos * 100))
        .sort((a, b) => a - b);
    };
    const pricesIn = (product: StoreProduct) =>
      [
        ...product.tiers.map((t) => t.unitPriceCents),
        ...(product.basePriceCents === null ? [] : [product.basePriceCents]),
      ].sort((a, b) => a - b);

    let customerId: string;
    let efectivoId: string;
    let feriaId: string;

    beforeEach(async () => {
      ({ id: customerId } = await wholesaler());
      await commit(customerId);
      // Efectivo (sin factura) y un canal propio con factura: ninguno de los dos cuenta.
      ({ id: efectivoId } = await channel('Efectivo', 'efectivo', ChannelKind.CASH));
      ({ id: feriaId } = await channel('Feria', 'feria', ChannelKind.CUSTOM));
      await prisma.productChannel.createMany({
        data: [efectivoId, feriaId].map((channelId) => ({
          productId: fx.productId,
          channelId,
          isEnabled: true,
        })),
      });
      await productOn('Solo efectivo', 'PTK-TEST-000002', [efectivoId]);
      await productOn('Solo feria', 'PTK-TEST-000003', [feriaId]);
    });

    it('llega sin precio, y ningún producto trae el precio de otro canal', async () => {
      const res = await get('web-regaleria').expect(200);
      const byName: Record<string, StoreProduct> = Object.fromEntries(
        (res.body.products as StoreProduct[]).map((p) => [p.name, p]),
      );
      expect(Object.keys(byName).sort()).toEqual(['Producto test', 'Solo efectivo', 'Solo feria']);

      // Sin Venta Directa: va igual, para pedirlo, pero sin escalas ni precio.
      for (const name of ['Solo efectivo', 'Solo feria']) {
        expect(byName[name]).toMatchObject({ tiers: [], basePriceCents: null });
      }

      // El que tiene Venta Directa trae esos precios, no los de los otros canales.
      const producto = byName['Producto test']!;
      const directa = await centsOn(customerId, fx.productId, fx.channelId);
      expect(pricesIn(producto)).toEqual(directa);
      const otros = [
        ...(await centsOn(customerId, fx.productId, efectivoId)),
        ...(await centsOn(customerId, fx.productId, feriaId)),
        ...(await centsOn(customerId, byName['Solo efectivo']!.productId, efectivoId)),
        ...(await centsOn(customerId, byName['Solo feria']!.productId, feriaId)),
      ];
      expect(otros.length).toBeGreaterThan(0);
      for (const cents of otros) expect(directa).not.toContain(cents);
      const todos = Object.values(byName).flatMap(pricesIn);
      for (const cents of otros) expect(todos).not.toContain(cents);
    });

    it('el PDF tampoco cae a otro canal y dice "A cotizar"', async () => {
      const render = jest.spyOn(app.get(CustomerCatalogPdfService), 'render');
      try {
        await get('web-regaleria', key, 'catalog.pdf').expect(200);
        expect(render).toHaveBeenCalledTimes(1);
        const [data, options] = render.mock.calls[0]!;
        expect(options).toEqual({ showMargins: false, noPrice: 'A cotizar' });
        for (const name of ['Solo efectivo', 'Solo feria']) {
          expect(data.products.find((p) => p.name === name)).toMatchObject({
            channelName: null,
            tiers: [],
            basePrice: null,
          });
        }
      } finally {
        render.mockRestore();
      }
    });

    it('el catálogo del panel sigue cayendo al primer canal con precio', async () => {
      const catalog = await app
        .get(CustomerCatalogService)
        .forCustomer(customerId, { noInvoice: true });
      const byName = Object.fromEntries(catalog.products.map((p) => [p.name, p]));
      expect(byName['Solo efectivo']).toMatchObject({ channelName: 'Efectivo' });
      expect(byName['Solo feria']).toMatchObject({ channelName: 'Feria' });
      expect(byName['Solo feria']!.basePrice).toEqual(expect.any(Number));
    });
  });

  it('sin el alcance b2b:read, 403', async () => {
    await wholesaler();
    await get('web-regaleria', await newKey(['ping'])).expect(403);
  });
});
