import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { CustomerSuspensionReason, CustomerType } from '@prisma/client';
import {
  customerFormValues,
  customerSaveBody,
  type CustomerFormSource,
  type CustomerTypeKey,
} from '@tienda3d/shared';
import request from 'supertest';
import { AppModule } from '@/app.module';
import {
  MARGINS_PERMISSION,
  MONTHLY_CLOSE_PERMISSION,
} from '@/common/decorators/permissions.decorator';
import { HttpExceptionFilter } from '@/common/filters/http-exception.filter';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { generateIntegrationKey } from '@/common/integration-auth/integration-keys';
import { PrismaService } from '@/common/prisma/prisma.service';
import { startOfBusinessMonth } from '@/common/utils/date';
import { accessTokenWith, seedFixtures, truncateAll, type Fixtures } from '../../../test/harness';
import { integrationCall } from '../../../test/integration-client';

interface Tier {
  minQty: number;
  maxQty: number | null;
}
interface PricesResponse {
  channels: Array<{ channelId: string; tiers: Tier[] }>;
}
interface MonthlyClose {
  evaluatedCommitments: number;
  suspendedCommitments: number;
  actions: Array<{ customerName: string; suspended: boolean }>;
}

/**
 * F27·6: el piso de escala, el compromiso del mes y la suspensión son del trato
 * mayorista. Un mayorista que pasa a consignación, especial o estándar conserva
 * sus categorías, pero el cierre mensual no lo evalúa, sus precios salen sin el
 * piso y la tienda no le muestra compromisos ni suspensión. El tipo se cambia
 * como en el panel: se lee la ficha, se arma con `customerFormValues` y se
 * guarda lo que arma `customerSaveBody`. La categoría tiene dos escalas: de 1 a
 * 9 y de 10 en adelante; con el piso de 10, una unidad paga como diez (una sola
 * escala desde 1).
 */
describe('[int] Un cliente que deja de ser mayorista no arrastra compromisos (F27·6)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let fx: Fixtures;
  let token: string;
  let storeKey: string;

  const panel = () => {
    const auth = (r: request.Test) => r.set('Authorization', `Bearer ${token}`);
    const server = () => request(app.getHttpServer());
    return {
      get: (path: string) => auth(server().get(path)),
      post: (path: string, body: object = {}) => auth(server().post(path)).send(body),
      patch: (path: string, body: object) => auth(server().patch(path)).send(body),
    };
  };

  /** Le cambia el tipo desde la ficha, como el panel. */
  const changeType = async (id: string, type: CustomerTypeKey) => {
    const { body } = await panel().get(`/customers/${id}`).expect(200);
    const values = { ...customerFormValues(body as CustomerFormSource), type };
    await panel()
      .patch(`/customers/${id}`, customerSaveBody(values, { canStoreCatalog: false }))
      .expect(200);
  };

  /** Las escalas del producto para el cliente, en el canal de los fixtures. */
  const tiersFor = async (customerId: string): Promise<Tier[]> => {
    const { body } = await panel()
      .get(`/customers/${customerId}/products/${fx.productId}/prices`)
      .expect(200);
    const channel = (body as PricesResponse).channels.find((c) => c.channelId === fx.channelId)!;
    return channel.tiers.map(({ minQty, maxQty }) => ({ minQty, maxQty }));
  };
  const WITH_FLOOR: Tier[] = [{ minQty: 1, maxQty: null }];
  const WITHOUT_FLOOR: Tier[] = [
    { minQty: 1, maxQty: 9 },
    { minQty: 10, maxQty: null },
  ];

  /** El cierre del mes anterior, como el botón de Clientes. */
  const monthlyClose = async (): Promise<MonthlyClose> =>
    (await panel().post('/customers/cron/monthly-close').expect(201)).body as MonthlyClose;

  /** El catálogo que la tienda le muestra en Mi cuenta, pedido como lo pide el sitio. */
  const storeCatalog = async () =>
    (
      await integrationCall(
        app,
        'GET',
        '/integrations/storefront/v1/customers/web-regaleria/catalog',
        {
          key: storeKey,
        },
      ).expect(200)
    ).body as { customerType: string; commitments: Array<{ suspended: boolean }> };

  /**
   * Un mayorista con catálogo en la tienda y, en la categoría, piso de 10 y
   * compromiso de 20 unidades por mes.
   */
  const wholesaler = async (suspended = false) => {
    const customer = await prisma.customer.create({
      data: {
        name: 'Regalería Sur',
        type: CustomerType.WHOLESALE,
        externalId: 'web-regaleria',
        hasPortalAccess: true,
        categoryCommitments: {
          create: [
            {
              categoryId: fx.categoryId,
              minTierQty: 10,
              monthlyCommitmentQty: 20,
              ...(suspended && {
                isWholesaleSuspended: true,
                suspensionReason: CustomerSuspensionReason.MONTHLY_COMMITMENT_MISSED,
                suspendedAt: new Date(),
              }),
            },
          ],
        },
      },
    });
    return customer.id;
  };

  const commitmentOf = (customerId: string) =>
    prisma.customerCategoryCommitment.findFirstOrThrow({ where: { customerId } });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    // Con el cuerpo crudo, como main.ts: la API de integración verifica la firma del sitio (F29·1).
    app = moduleRef.createNestApplication({ rawBody: true });
    // Igual que main.ts: la autenticación es un guard global.
    app.useGlobalGuards(new JwtAuthGuard(app.get(Reflector)));
    app.useGlobalFilters(new HttpExceptionFilter());
    // Un solo servidor en 127.0.0.1 para toda la suite: si supertest abre un
    // puerto al azar por pedido, en macOS puede caer en uno que otro proceso ya
    // escucha y el pedido le llega a ese (404).
    await app.listen(0, '127.0.0.1');
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await prisma.integrationClient.deleteMany();
    await app.close();
  });

  beforeEach(async () => {
    await truncateAll(prisma);
    await prisma.integrationClient.deleteMany();
    fx = await seedFixtures(prisma);
    // El canal de los fixtures hace de Venta Directa, de donde sale el catálogo de la tienda.
    await prisma.channel.update({ where: { id: fx.channelId }, data: { slug: 'directa' } });
    await prisma.categoryPriceTier.createMany({
      data: [
        {
          categoryId: fx.categoryId,
          channelId: fx.channelId,
          minQty: 1,
          maxQty: 9,
          markupPct: 100,
        },
        { categoryId: fx.categoryId, channelId: fx.channelId, minQty: 10, markupPct: 50 },
      ],
    });
    token = await accessTokenWith(
      app,
      [
        'customer:read',
        'customer:write',
        MONTHLY_CLOSE_PERMISSION,
        MARGINS_PERMISSION,
        'quote:create',
      ],
      fx.userId,
    );
    const generated = generateIntegrationKey();
    await prisma.integrationClient.create({
      data: {
        name: 'storefront',
        keyHash: generated.hash,
        keyPrefix: generated.prefix,
        scopes: ['b2b:read'],
      },
    });
    storeKey = generated.key;
  });

  it('un mayorista con compromiso que pasa a consignación no se suspende en el cierre ni conserva el piso de escala', async () => {
    const id = await wholesaler();
    // Otro mayorista que tampoco llegó al compromiso: a ese el cierre sí lo suspende.
    await prisma.customer.create({
      data: {
        name: 'Bazar Norte',
        type: CustomerType.WHOLESALE,
        categoryCommitments: {
          create: [{ categoryId: fx.categoryId, minTierQty: 10, monthlyCommitmentQty: 20 }],
        },
      },
    });
    expect(await tiersFor(id)).toEqual(WITH_FLOOR);

    await changeType(id, 'CONSIGNMENT');

    const summary = await monthlyClose();
    expect(summary).toMatchObject({ evaluatedCommitments: 1, suspendedCommitments: 1 });
    expect(summary.actions).toEqual([
      expect.objectContaining({ customerName: 'Bazar Norte', suspended: true }),
    ]);
    expect(await commitmentOf(id)).toMatchObject({
      isWholesaleSuspended: false,
      suspensionReason: null,
    });
    expect(await tiersFor(id)).toEqual(WITHOUT_FLOOR);

    // Conserva la categoría: la sigue viendo y se le cotiza, pero la tienda no le
    // muestra un compromiso que ya no tiene.
    expect(await storeCatalog()).toMatchObject({ customerType: 'CONSIGNMENT', commitments: [] });
  });

  it('un mayorista suspendido que pasa a especial deja de verse suspendido en la tienda', async () => {
    const id = await wholesaler(true);
    expect((await storeCatalog()).commitments).toEqual([
      expect.objectContaining({ suspended: true }),
    ]);

    await changeType(id, 'SPECIAL');

    expect(await storeCatalog()).toMatchObject({ customerType: 'SPECIAL', commitments: [] });
    // El cierre tampoco lo evalúa: la suspensión queda guardada, sin valer.
    expect((await monthlyClose()).evaluatedCommitments).toBe(0);
  });

  it('lo que compra como consignación suma a su categoría sin el compromiso de mayorista', async () => {
    const id = await wholesaler();
    await changeType(id, 'CONSIGNMENT');

    const { body: quote } = await panel()
      .post('/quotes', {
        customerId: id,
        channelId: fx.channelId,
        items: [{ type: 'PRODUCT', productId: fx.productId, quantity: 3 }],
      })
      .expect(201);
    await panel().patch(`/quotes/${quote.id}/status`, { status: 'SENT' }).expect(200);
    await panel().patch(`/quotes/${quote.id}/status`, { status: 'ACCEPTED' }).expect(200);

    const volume = await prisma.customerMonthlyVolume.findFirstOrThrow({
      where: { customerId: id, monthStart: startOfBusinessMonth(new Date()) },
    });
    expect(Number(volume.unitsSold)).toBe(3);
    expect(volume.committedQty).toBeNull();
  });

  it('si vuelve a ser mayorista, recupera su piso y su compromiso', async () => {
    const id = await wholesaler();
    await changeType(id, 'STANDARD');
    expect(await tiersFor(id)).toEqual(WITHOUT_FLOOR);

    await changeType(id, 'WHOLESALE');

    expect(await tiersFor(id)).toEqual(WITH_FLOOR);
    expect((await storeCatalog()).commitments).toEqual([
      expect.objectContaining({ committedQty: 20, suspended: false }),
    ]);
    expect(await monthlyClose()).toMatchObject({ evaluatedCommitments: 1 });
  });
});
