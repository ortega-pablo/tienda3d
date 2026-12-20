import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { SchedulerRegistry } from '@nestjs/schedule';
import { Test } from '@nestjs/testing';
import { showsOutboxAlert, type OutboxStatusDto } from '@tienda3d/shared';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { HttpExceptionFilter } from '@/common/filters/http-exception.filter';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { PrismaService } from '@/common/prisma/prisma.service';
import { FakeStorefront } from '../../../test/fake-storefront';
import { accessTokenWith, seedFixtures, truncateAll, type Fixtures } from '../../../test/harness';
import {
  GIVE_UP_AFTER_MS,
  OUTBOX_TARGET,
  OutboxDispatcher,
  type OutboxTarget,
} from './outbox-dispatcher.service';

const SECRET = 's'.repeat(40);

/**
 * F27·9: la alerta "El sitio no está recibiendo los cambios del sistema" se
 * resuelve desde el panel. Reintentar vuelve a mandar los avisos abandonados;
 * descartarlos los marca sin borrarlos. Por HTTP, con el sitio de mentira.
 */
describe('[int] Alerta de avisos al sitio: reintentar y descartar (F27·9)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let fx: Fixtures;
  let token: string;
  const target: OutboxTarget = { url: '', secret: SECRET };
  const storefront = new FakeStorefront();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(OUTBOX_TARGET)
      .useValue(target)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalGuards(new JwtAuthGuard(app.get(Reflector)));
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();
    // Un solo servidor por suite, en IPv4: con uno por request, en macOS
    // supertest da 404 sueltos al correr con otras suites.
    await app.listen(0, '127.0.0.1');
    // Que solo despache lo que piden los tests.
    app.get(SchedulerRegistry).deleteInterval('outbox-dispatch');
    jest.spyOn(app.get(OutboxDispatcher), 'soon').mockImplementation(() => undefined);
    prisma = app.get(PrismaService);
    // Un puerto libre que después se reusa: el sitio arranca "apagado".
    await storefront.start();
    target.url = `http://127.0.0.1:${storefront.port}/api/internal/events`;
    await storefront.stop();
  });

  afterAll(async () => {
    await storefront.stop();
    await app.close();
  });

  beforeEach(async () => {
    await truncateAll(prisma);
    await prisma.outboxEvent.deleteMany();
    fx = await seedFixtures(prisma);
    token = await accessTokenWith(app, ['ecommerce:read', 'ecommerce:settings'], fx.userId);
    storefront.received = [];
    storefront.status = 200;
  });

  afterEach(async () => {
    await storefront.stop();
  });

  /** Un aviso que se reintentó 48 h sin llegar y quedó abandonado. */
  const abandoned = (type = 'order.fulfillment_changed') => {
    const createdAt = new Date(Date.now() - GIVE_UP_AFTER_MS - 3_600_000);
    return prisma.outboxEvent.create({
      data: {
        type,
        payload: { externalId: 'TP-0001', status: 'READY' },
        attempts: 52,
        lastError: 'ECONNREFUSED',
        createdAt,
        nextAttemptAt: new Date(createdAt.getTime() + GIVE_UP_AFTER_MS),
        failedAt: new Date(createdAt.getTime() + GIVE_UP_AFTER_MS),
      },
    });
  };

  const server = () => request(app.getHttpServer());
  const status = async (auth = token): Promise<OutboxStatusDto> =>
    (await server().get('/web-catalog/outbox').set('Authorization', `Bearer ${auth}`).expect(200))
      .body as OutboxStatusDto;
  const post = (path: 'retry' | 'discard', auth = token) =>
    server().post(`/web-catalog/outbox/${path}`).set('Authorization', `Bearer ${auth}`);

  it('reintentar vuelve a mandar un aviso abandonado y, sin abandonados, la alerta desaparece', async () => {
    const event = await abandoned();
    const antes = await status();
    expect(antes).toMatchObject({ failed: 1, stuck: 0, lastError: 'ECONNREFUSED' });
    expect(showsOutboxAlert(antes)).toBe(true);

    await storefront.start(storefront.port);
    const res = await post('retry').expect(200);
    expect(res.body).toEqual({ retried: 1, delivered: 1, failed: 0, pending: 0, lastError: null });

    // El sitio lo recibió con su id de siempre, así que si ya lo tenía no se duplica.
    expect(storefront.received).toHaveLength(1);
    expect(storefront.received[0]!.headers['x-tp-event-id']).toBe(event.id);
    expect(JSON.parse(storefront.received[0]!.body)).toEqual({
      event: 'order.fulfillment_changed',
      externalId: 'TP-0001',
      status: 'READY',
    });
    const fila = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: event.id } });
    expect(fila).toMatchObject({ failedAt: null, lastError: null, attempts: 53 });
    expect(fila.deliveredAt).not.toBeNull();

    const despues = await status();
    expect(despues).toMatchObject({ pending: 0, stuck: 0, failed: 0, lastError: null });
    expect(showsOutboxAlert(despues)).toBe(false);
  });

  it('con el sitio todavía rechazándolo, vuelve a quedar abandonado con el error nuevo', async () => {
    const event = await abandoned();
    await storefront.start(storefront.port);
    storefront.status = 500;

    const res = await post('retry').expect(200);
    expect(res.body).toEqual({
      retried: 1,
      delivered: 0,
      failed: 1,
      pending: 0,
      lastError: 'HTTP 500',
    });
    expect(storefront.received).toHaveLength(1);
    const fila = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: event.id } });
    expect(fila.failedAt).not.toBeNull();
    expect(fila.deliveredAt).toBeNull();
    expect(await status()).toMatchObject({ failed: 1, stuck: 0, lastError: 'HTTP 500' });
  });

  it('descartar no borra el aviso: deja de contar en la alerta y no se manda más', async () => {
    const event = await abandoned();
    // Uno que se sigue reintentando no es abandonado: no se descarta.
    const enCola = await prisma.outboxEvent.create({
      data: { type: 'catalog.changed', payload: { scope: 'catalog', ids: [] } },
    });

    expect((await post('discard').expect(200)).body).toEqual({ discarded: 1 });

    const fila = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: event.id } });
    expect(fila).toMatchObject({ discardedById: fx.userId, lastError: 'ECONNREFUSED' });
    expect(fila.discardedAt).not.toBeNull();
    expect(fila.failedAt).not.toBeNull();
    expect(await prisma.outboxEvent.findUniqueOrThrow({ where: { id: enCola.id } })).toMatchObject({
      discardedAt: null,
      failedAt: null,
    });

    const despues = await status();
    expect(despues).toMatchObject({ failed: 0, stuck: 0, lastError: null });
    expect(showsOutboxAlert(despues)).toBe(false);

    // Ni reintentar ni el despacho de siempre lo vuelven a mandar.
    await prisma.outboxEvent.delete({ where: { id: enCola.id } });
    await storefront.start(storefront.port);
    expect((await post('retry').expect(200)).body).toMatchObject({ retried: 0 });
    expect(await app.get(OutboxDispatcher).dispatchDue()).toEqual({
      delivered: 0,
      retried: 0,
      failed: 0,
    });
    expect(storefront.received).toEqual([]);
  });

  it('reintentar y descartar piden ecommerce:settings; ver la alerta, ecommerce:read', async () => {
    const event = await abandoned();
    const soloLectura = await accessTokenWith(app, ['ecommerce:read', 'ecommerce:write']);

    expect(await status(soloLectura)).toMatchObject({ failed: 1 });
    await post('retry', soloLectura).expect(403);
    await post('discard', soloLectura).expect(403);

    const fila = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: event.id } });
    expect(fila).toMatchObject({ discardedAt: null, deliveredAt: null });
    expect(fila.failedAt).not.toBeNull();
  });
});
