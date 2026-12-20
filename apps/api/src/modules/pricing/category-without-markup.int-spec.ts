import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ChannelKind, CustomerType, TaxMode } from '@prisma/client';
import type { QuoteItemPreviewDto } from '@tienda3d/shared';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { HttpExceptionFilter } from '@/common/filters/http-exception.filter';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { PrismaService } from '@/common/prisma/prisma.service';
import { accessTokenWith, seedFixtures, truncateAll, type Fixtures } from '../../../test/harness';
import type { ProductPricesWithoutMargins } from './margins';

/**
 * F27·11: una categoría sin markup para un canal (sin markup base, propio ni
 * heredado, y sin escalas en ese canal) cobra sin ganancia, y ahora lo avisa en
 * la cotización de catálogo, en los precios del producto y en los de un
 * cliente. El aviso no lleva montos ni markups: lo recibe también quien no
 * tiene "Ver costos y márgenes" (F25·8). Por HTTP, con lo que recibe el panel.
 */
describe('[int] Categoría sin markup para el canal: el aviso (F27·11)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let fx: Fixtures;
  let token: string;
  /** El canal donde "Mates" sí tiene escalas. */
  let mayoristaId: string;
  let matesProductId: string;

  const aviso = (canal: string) =>
    `La categoría Mates no tiene markup para el canal ${canal}: el precio sale sin ganancia. Cargalo en Catálogo → Categorías.`;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    // Igual que main.ts: la autenticación es un guard global.
    app.useGlobalGuards(new JwtAuthGuard(app.get(Reflector)));
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();
    // Un solo servidor por suite, en IPv4: con uno por pedido, en macOS
    // supertest da 404 sueltos al correr con otras suites.
    await app.listen(0, '127.0.0.1');
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await truncateAll(prisma);
    fx = await seedFixtures(prisma);
    // Sin "Ver costos y márgenes": el aviso tiene que llegar igual.
    token = await accessTokenWith(app, ['quote:create', 'product:read', 'customer:read']);

    const mayorista = await prisma.channel.create({
      data: {
        name: 'Mayorista test',
        slug: 'mayorista-test',
        kind: ChannelKind.CUSTOM,
        taxMode: TaxMode.SIMPLE,
        commissionPct: 0,
        unifiedRegimePct: 4,
        sortOrder: 1,
      },
    });
    mayoristaId = mayorista.id;
    // "Mates" no tiene markup base y tiene escalas solo en el canal mayorista.
    const mates = await prisma.category.create({
      data: {
        name: 'Mates',
        slug: 'mates',
        priceTiers: {
          create: [{ channelId: mayoristaId, minQty: 1, maxQty: null, markupPct: 50 }],
        },
      },
    });
    const product = await prisma.product.create({
      data: {
        name: 'Mate test',
        sku: 'PTK-TEST-000002',
        categoryId: mates.id,
        pieces: {
          create: [
            { name: 'Cuerpo', grams: 60, printMinutes: 120, defaultFilamentId: fx.filamentId },
          ],
        },
        channels: {
          create: [
            { channelId: fx.channelId, isEnabled: true },
            { channelId: mayoristaId, isEnabled: true },
          ],
        },
      },
    });
    matesProductId = product.id;
  });

  const server = () => request(app.getHttpServer());

  const preview = async (productId: string, channelId: string, customerId?: string) => {
    const res = await server()
      .post('/quotes/preview-item')
      .set('Authorization', `Bearer ${token}`)
      .send({
        channelId,
        ...(customerId ? { customerId } : {}),
        item: { type: 'PRODUCT', productId, quantity: 3 },
      })
      .expect(201);
    return res.body as QuoteItemPreviewDto;
  };

  const blockOf = (prices: ProductPricesWithoutMargins, channelId: string) =>
    prices.channels.find((c) => c.channelId === channelId)!;

  it('la cotización de catálogo lo avisa en el canal sin markup, y no en el que tiene escalas', async () => {
    const sinMarkup = await preview(matesProductId, fx.channelId);
    expect(sinMarkup.warnings).toEqual([aviso('Venta Directa test')]);
    expect(sinMarkup.unitPrice).toBeGreaterThan(0);
    // Sin el permiso, la vista previa no trae la ganancia ni el costo.
    expect(sinMarkup).not.toHaveProperty('unitProfit');
    expect(sinMarkup).not.toHaveProperty('unitCost');

    const conEscala = await preview(matesProductId, mayoristaId);
    expect(conEscala.warnings).toEqual([]);

    // Un producto de una categoría con markup no avisa.
    expect((await preview(fx.productId, fx.channelId)).warnings).toEqual([]);
  });

  it('la ganancia sale en 0 con el aviso, y el markup propio del cliente especial la pone', async () => {
    const admin = await accessTokenWith(app, ['quote:create', 'pricing:margins:read']);
    const conMargen = await server()
      .post('/quotes/preview-item')
      .set('Authorization', `Bearer ${admin}`)
      .send({
        channelId: fx.channelId,
        item: { type: 'PRODUCT', productId: matesProductId, quantity: 3 },
      })
      .expect(201);
    expect(conMargen.body.unitProfit).toBe(0);
    expect(conMargen.body.warnings).toEqual([aviso('Venta Directa test')]);

    const especial = await prisma.customer.create({
      data: {
        name: 'Especial test',
        type: CustomerType.SPECIAL,
        allowedProducts: { create: [{ productId: matesProductId, customMarkupPct: 40 }] },
      },
    });
    expect((await preview(matesProductId, fx.channelId, especial.id)).warnings).toEqual([]);
  });

  it('los precios del producto lo avisan en el canal, sin precio y sin montos', async () => {
    const prices = (
      await server()
        .get(`/products/${matesProductId}/prices`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200)
    ).body as ProductPricesWithoutMargins;

    const directa = blockOf(prices, fx.channelId);
    expect(directa.warnings).toEqual([aviso('Venta Directa test')]);
    // Sin markup no hay precio que mostrar ni que publicar en la tienda.
    expect(directa.base).toBeNull();
    expect(directa.tiers).toEqual([]);

    const mayorista = blockOf(prices, mayoristaId);
    expect(mayorista.warnings).toEqual([]);
    expect(mayorista.tiers).toHaveLength(1);
    expect(mayorista.tiers[0]!.line.finalPrice).toBeGreaterThan(0);

    const conMarkup = (
      await server()
        .get(`/products/${fx.productId}/prices`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200)
    ).body as ProductPricesWithoutMargins;
    expect(blockOf(conMarkup, fx.channelId).warnings).toEqual([]);
  });

  it('los precios para un cliente lo avisan junto al precio sin ganancia', async () => {
    const comun = await prisma.customer.create({
      data: { name: 'Común test', type: CustomerType.STANDARD },
    });
    const prices = (
      await server()
        .get(`/customers/${comun.id}/products/${matesProductId}/prices`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200)
    ).body as ProductPricesWithoutMargins;

    const directa = blockOf(prices, fx.channelId);
    expect(directa.warnings).toEqual([aviso('Venta Directa test')]);
    expect(directa.base!.finalPrice).toBeGreaterThan(0);
    expect(directa.base!.warnings).toEqual([aviso('Venta Directa test')]);
    expect(blockOf(prices, mayoristaId).warnings).toEqual([]);
  });
});
