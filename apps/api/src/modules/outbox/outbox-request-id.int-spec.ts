import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { SchedulerRegistry } from '@nestjs/schedule';
import { Test } from '@nestjs/testing';
import { WebAvailability } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { HttpExceptionFilter } from '@/common/filters/http-exception.filter';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { verifyEvent } from '@/common/integration-auth/event-signature';
import {
  generateIntegrationKey,
  INTEGRATION_SCOPES,
} from '@/common/integration-auth/integration-keys';
import { PrismaService } from '@/common/prisma/prisma.service';
import { StorefrontOrdersService } from '@/modules/storefront-integration/storefront-orders.service';
import { WebProductsService } from '@/modules/web-catalog/web-products.service';
import { WebPublicationService } from '@/modules/web-catalog/web-publication.service';
import { WebVariantsService } from '@/modules/web-catalog/web-variants.service';
import { FakeStorefront } from '../../../test/fake-storefront';
import { accessTokenWith, seedFixtures, truncateAll, type Fixtures } from '../../../test/harness';
import { integrationCall } from '../../../test/integration-client';
import { OUTBOX_TARGET, OutboxDispatcher, type OutboxTarget } from './outbox-dispatcher.service';

const SECRET = 's'.repeat(40);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * F29·2: un pedido se sigue con el mismo id en los logs de los dos sistemas. La
 * API usa el `x-request-id` que llega (el de Caddy, por el sitio o por el panel)
 * si es válido, lo devuelve, y cada aviso que ese request origina lo lleva de
 * vuelta al sitio en `X-Request-Id`. Por HTTP, con el sitio de mentira.
 */
describe('[int] Un pedido se sigue con el mismo id en los dos sistemas (F29·2)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let dispatcher: OutboxDispatcher;
  let fx: Fixtures;
  let key: string;
  let variantId: string;
  let price: number;
  const target: OutboxTarget = { url: '', secret: SECRET };
  const storefront = new FakeStorefront();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(OUTBOX_TARGET)
      .useValue(target)
      .compile();
    app = moduleRef.createNestApplication({ rawBody: true });
    app.useGlobalGuards(new JwtAuthGuard(app.get(Reflector)));
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();
    // Un solo servidor por suite, en IPv4: con uno por request, en macOS
    // supertest da 404 sueltos al correr con otras suites.
    await app.listen(0, '127.0.0.1');
    // Que solo despache lo que piden los tests.
    app.get(SchedulerRegistry).deleteInterval('outbox-dispatch');
    dispatcher = app.get(OutboxDispatcher);
    jest.spyOn(dispatcher, 'soon').mockImplementation(() => undefined);
    prisma = app.get(PrismaService);
    await storefront.start();
    target.url = `http://127.0.0.1:${storefront.port}/api/internal/events`;
  });

  afterAll(async () => {
    await storefront.stop();
    await app.close();
  });

  beforeEach(async () => {
    await truncateAll(prisma);
    await prisma.integrationClient.deleteMany();
    await prisma.inboundEvent.deleteMany();
    fx = await seedFixtures(prisma);
    const generated = generateIntegrationKey();
    await prisma.integrationClient.create({
      data: {
        name: 'storefront',
        keyHash: generated.hash,
        keyPrefix: generated.prefix,
        scopes: [...INTEGRATION_SCOPES],
      },
    });
    key = generated.key;

    const pubId = (
      await app.get(WebProductsService).create(
        {
          name: 'Lámpara Trapecio',
          description: 'Lámpara de mesa.',
          members: [{ productId: fx.productId, valueLabel: '280' }],
        },
        fx.userId,
      )
    ).id;
    await app.get(WebVariantsService).regenerate(pubId, fx.userId);
    await prisma.webImage.create({
      data: { webProductId: pubId, path: 'catalog/x.webp', width: 10, height: 10 },
    });
    await app.get(WebPublicationService).publish(pubId, fx.userId);
    const [variant] = await prisma.$queryRaw<Array<{ id: string; price_cents: number }>>`
      SELECT id, price_cents FROM storefront_v1.variants`;
    variantId = variant!.id;
    price = variant!.price_cents;
    // Con stock: el pedido cambia lo que muestra la tienda y origina un aviso.
    await prisma.webVariant.update({
      where: { id: variantId },
      data: { availability: WebAvailability.STOCK_ONLY, stockQuantity: 5 },
    });
    await prisma.outboxEvent.deleteMany();
    storefront.received = [];
    storefront.status = 200;
  });

  const order = () => ({
    externalId: randomUUID(),
    number: 1001,
    customer: {
      externalId: 'web-ana',
      email: 'ana@example.com',
      firstName: 'Ana',
      lastName: 'Prueba',
      phone: '',
      documentNumber: null,
    },
    paymentMethod: 'BANK_TRANSFER' as const,
    paymentStatus: 'AWAITING_TRANSFER' as const,
    deliveryMethod: 'PICKUP' as const,
    shipping: null,
    shippingLabel: 'Retiro por el taller',
    shippingCents: 0,
    subtotalCents: price,
    totalCents: price,
    customerNote: '',
    items: [
      {
        webVariantId: variantId,
        quantity: 1,
        unitPriceCents: price,
        productName: 'Lámpara Trapecio',
        variantLabel: '280',
        selections: [],
      },
    ],
  });

  /** El pedido como lo registra el checkout del sitio: firmado y con su x-request-id. */
  const placeFromStorefront = (requestId: string) =>
    integrationCall(app, 'POST', '/integrations/storefront/v1/orders', {
      key,
      body: { ...order(), placedAt: '2026-12-20T15:00:00Z' },
    }).set('X-Request-Id', requestId);

  /** Despacha y devuelve lo que recibió el sitio, con la firma verificada. */
  const deliver = async () => {
    const now = new Date();
    const result = await dispatcher.dispatchDue(now);
    expect(result).toMatchObject({ retried: 0, failed: 0 });
    return storefront.received.map((r) => {
      expect(
        verifyEvent({
          secrets: [SECRET],
          timestamp: r.headers['x-tp-timestamp'] as string,
          signature: r.headers['x-tp-signature'] as string,
          body: r.body,
          now: Math.floor(now.getTime() / 1000),
        }),
      ).toEqual({ ok: true });
      return {
        type: (JSON.parse(r.body) as { event: string }).event,
        eventId: r.headers['x-tp-event-id'],
        requestId: r.headers['x-request-id'],
      };
    });
  };

  it('el pedido del sitio llega con su x-request-id: la API lo usa, lo devuelve y el aviso que origina lo lleva de vuelta', async () => {
    const id = randomUUID(); // como el que pone Caddy
    const res = await placeFromStorefront(id).expect(201);
    expect(res.body).toMatchObject({ code: 'W-2026-0001' });
    // El mismo de los logs de la API (genReqId), que la firma no cubre ni rompe.
    expect(res.headers['x-request-id']).toBe(id);

    const [event] = await prisma.outboxEvent.findMany();
    expect(event).toMatchObject({ type: 'catalog.changed', requestId: id });
    expect(await deliver()).toEqual([
      { type: 'catalog.changed', eventId: event!.id, requestId: id },
    ]);
  });

  it('lo que el taller hace en el panel le llega al sitio con el id de ese request', async () => {
    const placed = await placeFromStorefront(randomUUID()).expect(201);
    const webOrder = await prisma.webOrder.findUniqueOrThrow({
      where: { code: placed.body.code as string },
    });
    await prisma.outboxEvent.deleteMany();
    const token = await accessTokenWith(app, ['ecommerce:read', 'ecommerce:payments'], fx.userId);

    // La transferencia acreditada (F22·3), con el id que puso Caddy y reenvió el proxy del panel.
    const id = randomUUID();
    const res = await request(app.getHttpServer())
      .post(`/web-orders/${webOrder.id}/confirm-transfer`)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Request-Id', id)
      .send({ amountCents: webOrder.totalCents, operationNumber: 'OP-4471' })
      .expect(201);
    expect(res.headers['x-request-id']).toBe(id);

    const [event] = await prisma.outboxEvent.findMany();
    expect(event).toMatchObject({ type: 'order.payment_confirmed_manually', requestId: id });
    expect(await deliver()).toEqual([
      { type: 'order.payment_confirmed_manually', eventId: event!.id, requestId: id },
    ]);
  });

  it.each([
    ['demasiado largo', 'x'.repeat(129)],
    ['con espacios', 'id falso'],
    ['con comillas y llaves', '{"nivel":"falso"}'],
  ])('un x-request-id %s se descarta: el aviso lleva el que generó la API', async (_, bad) => {
    const res = await placeFromStorefront(bad).expect(201);
    const generated = res.headers['x-request-id'] as string;
    expect(generated).toMatch(UUID);

    const [event] = await prisma.outboxEvent.findMany();
    expect(event!.requestId).toBe(generated);
    const [received] = await deliver();
    expect(received!.requestId).toBe(generated);
  });

  it('lo que no nace de un request (una tarea programada) viaja con el id del aviso', async () => {
    await app.get(StorefrontOrdersService).place({ ...order(), placedAt: new Date() });

    const [event] = await prisma.outboxEvent.findMany();
    expect(event).toMatchObject({ type: 'catalog.changed', requestId: null });
    expect(await deliver()).toEqual([
      { type: 'catalog.changed', eventId: event!.id, requestId: event!.id },
    ]);
  });
});
