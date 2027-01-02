import { Logger } from '@nestjs/common';
import {
  OutboxDispatcher,
  RETRY_FIRST_MS,
  SOON_DELAY_MS,
  type OutboxTarget,
} from './outbox-dispatcher.service';

/**
 * F29·8: cuándo despierta el despachador, con Prisma y fetch de mentira y el
 * reloj de Jest. Lo que pasa contra una base y un sitio de verdad está en
 * `outbox.int-spec.ts`.
 */
describe('OutboxDispatcher: cuándo despacha', () => {
  const realFetch = global.fetch;
  let warn: jest.SpyInstance;
  let log: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2027-01-01T12:00:00Z') });
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    global.fetch = realFetch;
  });

  /** Un aviso pendiente, la cola de Prisma y el próximo vencimiento que devuelve. */
  function make(
    target: OutboxTarget = { url: 'http://storefront:3100/e', secret: 's'.repeat(40) },
  ) {
    const event = {
      id: 'evt-1',
      type: 'order.fulfillment_changed',
      payload: { externalId: 'TP-1', status: 'CANCELLED' },
      attempts: 0,
      nextAttemptAt: new Date(),
      createdAt: new Date(),
      requestId: null,
    };
    let pending: Date | null = null;
    const prisma = {
      outboxEvent: {
        findMany: jest.fn().mockResolvedValueOnce([event]).mockResolvedValue([]),
        update: jest.fn(
          async ({ data }: { data: { nextAttemptAt?: Date; deliveredAt?: Date } }) => {
            pending = data.deliveredAt ? null : (data.nextAttemptAt ?? null);
          },
        ),
        findFirst: jest.fn(async () => (pending ? { nextAttemptAt: pending } : null)),
      },
    };
    const dispatcher = new OutboxDispatcher(prisma as never, target);
    return { dispatcher, prisma, event };
  }

  const refused = () =>
    jest
      .fn()
      .mockRejectedValue(
        Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }),
      );

  it('un aviso nuevo no espera al reintento que ya estaba programado para más tarde', () => {
    const { dispatcher } = make();
    const tick = jest.spyOn(dispatcher, 'tick').mockResolvedValue(undefined);
    dispatcher.soon(60_000);
    dispatcher.soon();
    jest.advanceTimersByTime(SOON_DELAY_MS);
    expect(tick).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(60_000);
    expect(tick).toHaveBeenCalledTimes(1);
  });

  it('uno más tarde no atrasa el que ya está programado', () => {
    const { dispatcher } = make();
    const tick = jest.spyOn(dispatcher, 'tick').mockResolvedValue(undefined);
    dispatcher.soon();
    dispatcher.soon(60_000);
    jest.advanceTimersByTime(SOON_DELAY_MS);
    expect(tick).toHaveBeenCalledTimes(1);
  });

  it('si el sitio no contesta, el reintento sale a los 2 s, sin esperar el ciclo, y el log dice por qué', async () => {
    const { dispatcher } = make();
    global.fetch = refused();
    await dispatcher.tick();

    expect(warn).toHaveBeenCalledWith(
      'Aviso al sitio order.fulfillment_changed evt-1: falló el intento 1 (ECONNREFUSED), se reintenta en 2 s',
    );
    const tick = jest.spyOn(dispatcher, 'tick').mockResolvedValue(undefined);
    jest.advanceTimersByTime(RETRY_FIRST_MS - 1);
    expect(tick).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(tick).toHaveBeenCalledTimes(1);
  });

  it('al entregarlo en un reintento, el log dice en qué intento y cuánto tardó', async () => {
    const { dispatcher, event } = make();
    event.attempts = 1;
    event.createdAt = new Date(Date.now() - 5_300);
    global.fetch = jest.fn().mockResolvedValue(new Response(null, { status: 200 }));
    await dispatcher.tick();

    expect(log).toHaveBeenCalledWith(
      'Aviso al sitio order.fulfillment_changed evt-1: entregado al intento 2, a los 5.3 s de creado',
    );
    expect(warn).not.toHaveBeenCalled();
    // No queda nada pendiente: no se programa otro despacho.
    expect(jest.getTimerCount()).toBe(0);
  });

  it('si quedó algo vencido, sigue en un momento', async () => {
    const { dispatcher, prisma } = make();
    global.fetch = jest.fn().mockResolvedValue(new Response(null, { status: 200 }));
    prisma.outboxEvent.findFirst.mockResolvedValue({ nextAttemptAt: new Date(Date.now() - 1_000) });
    await dispatcher.tick();

    const tick = jest.spyOn(dispatcher, 'tick').mockResolvedValue(undefined);
    jest.advanceTimersByTime(SOON_DELAY_MS);
    expect(tick).toHaveBeenCalledTimes(1);
  });

  it('sin secreto no manda ni programa nada', async () => {
    const { dispatcher, prisma } = make({ url: 'http://storefront:3100/e', secret: undefined });
    global.fetch = jest.fn();
    await dispatcher.tick();
    expect(global.fetch).not.toHaveBeenCalled();
    expect(prisma.outboxEvent.findFirst).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('al cerrar la app no queda ningún despacho programado', () => {
    const { dispatcher } = make();
    dispatcher.soon(60_000);
    expect(jest.getTimerCount()).toBe(1);
    dispatcher.onModuleDestroy();
    expect(jest.getTimerCount()).toBe(0);
    dispatcher.soon();
    expect(jest.getTimerCount()).toBe(0);
  });
});
