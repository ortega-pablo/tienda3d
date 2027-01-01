import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { CustomerType, QuoteStatus } from '@prisma/client';
import type { AdhocItemPayload } from '@tienda3d/shared';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { HttpExceptionFilter } from '@/common/filters/http-exception.filter';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { PrismaService } from '@/common/prisma/prisma.service';
import { AppModule } from '@/app.module';
import { StorefrontB2bOrdersService } from '@/modules/storefront-integration/storefront-b2b-orders.service';
import {
  accessTokenWith,
  listenForTests,
  seedFixtures,
  truncateAll,
  type Fixtures,
} from '../../../test/harness';
import { QuoteExpiryService } from './quote-expiry.service';
import { isValidityOver } from './quote-validity';
import { QuotesService } from './quotes.service';

const DAY = 24 * 60 * 60 * 1000;

/**
 * F27·7 (D40): las cotizaciones enviadas vencen solas, con el mismo aviso a la
 * tienda que al vencerlas a mano, y una con la validez cumplida no se acepta:
 * vuelve a borrador y se envía de nuevo, con los precios del día.
 */
describe('[int] Validez de las cotizaciones', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let fx: Fixtures;
  let token: string;
  let customerId: string;
  let quotes: QuotesService;
  let expiry: QuoteExpiryService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalGuards(new JwtAuthGuard(app.get(Reflector)));
    app.useGlobalFilters(new HttpExceptionFilter());
    await listenForTests(app);
    prisma = app.get(PrismaService);
    quotes = app.get(QuotesService);
    expiry = app.get(QuoteExpiryService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await truncateAll(prisma);
    await prisma.outboxEvent.deleteMany();
    fx = await seedFixtures(prisma);
    await prisma.channel.update({ where: { id: fx.channelId }, data: { slug: 'directa' } });
    token = await accessTokenWith(app, ['quote:read', 'quote:create'], fx.userId);
    customerId = (
      await prisma.customer.create({
        data: {
          name: 'Regalería Sur',
          type: CustomerType.WHOLESALE,
          email: 'compras@regaleria.example.com',
          externalId: 'web-regaleria',
          hasPortalAccess: true,
          categoryCommitments: {
            create: { categoryId: fx.categoryId, monthlyCommitmentQty: 20 },
          },
        },
      })
    ).id;
  });

  /** Un pedido mayorista de la tienda: nace enviado (F21·3). */
  const storeOrder = async () => {
    const placed = await app.get(StorefrontB2bOrdersService).place({
      externalId: randomUUID(),
      customerExternalId: 'web-regaleria',
      note: '',
      items: [{ productId: fx.productId, quantity: 3, colors: {} }],
    });
    await prisma.outboxEvent.deleteMany();
    return placed;
  };
  const sentQuote = async (items: Parameters<QuotesService['create']>[0]['items']) => {
    const quote = await quotes.create(
      { customerName: 'Cliente test', channelId: fx.channelId, items },
      fx.userId,
    );
    await quotes.setStatus(quote.id, QuoteStatus.SENT, fx.userId);
    return quote;
  };
  const validUntil = (id: string, date: Date) =>
    prisma.quote.update({ where: { id }, data: { validUntil: date } });
  const statusOf = async (id: string) =>
    (await prisma.quote.findUniqueOrThrow({ where: { id } })).status;
  const setStatus = (id: string, status: string) =>
    request(app.getHttpServer())
      .patch(`/quotes/${id}/status`)
      .set('Authorization', `Bearer ${token}`)
      .send({ status });
  const notices = () =>
    prisma.outboxEvent.findMany({
      where: { type: 'b2b_order.status_changed' },
      orderBy: { createdAt: 'asc' },
    });

  // El proceso corre el lunes 11/01/2027 a las 00:05 de Argentina.
  const runAt = new Date('2027-01-11T03:05:00Z');

  it('el proceso diario vence una enviada con la validez cumplida y le avisa a la tienda', async () => {
    const placed = await storeOrder();
    // "Válida hasta" el viernes 08/01.
    await validUntil(placed.id, new Date('2027-01-08T15:00:00Z'));

    expect(await expiry.expireDue(runAt)).toBe(1);

    const quote = await prisma.quote.findUniqueOrThrow({ where: { id: placed.id } });
    expect(quote.status).toBe(QuoteStatus.EXPIRED);
    // El mismo aviso que vencerla a mano: la tienda la muestra vencida y le escribe al cliente.
    const sent = await notices();
    expect(sent.map((e) => e.payload)).toEqual([
      {
        externalId: quote.externalId,
        code: quote.code,
        status: 'EXPIRED',
        totalCents: placed.totalCents,
        rejectionNote: null,
        changedAt: expect.any(String),
      },
    ]);
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { entityId: placed.id, action: 'auto-expire' },
    });
    expect(audit).toMatchObject({
      actorId: null,
      before: { status: 'SENT' },
      after: { status: 'EXPIRED' },
    });

    // Correrlo de nuevo no repite nada.
    expect(await expiry.expireDue(runAt)).toBe(0);
    expect(await notices()).toHaveLength(1);
  });

  it('el último día de validez todavía vale, y solo vencen las enviadas', async () => {
    const lastDay = await storeOrder();
    await validUntil(lastDay.id, new Date('2027-01-11T15:00:00Z'));
    const draft = await quotes.create(
      {
        customerName: 'Cliente test',
        channelId: fx.channelId,
        items: [{ type: 'PRODUCT', productId: fx.productId, quantity: 1 }],
      },
      fx.userId,
    );
    await validUntil(draft.id, new Date('2027-01-08T15:00:00Z'));
    const own = await sentQuote([{ type: 'PRODUCT', productId: fx.productId, quantity: 1 }]);
    await validUntil(own.id, new Date('2027-01-10T15:00:00Z'));

    expect(await expiry.expireDue(runAt)).toBe(1);

    expect(await statusOf(lastDay.id)).toBe(QuoteStatus.SENT);
    expect(await statusOf(draft.id)).toBe(QuoteStatus.DRAFT);
    expect(await statusOf(own.id)).toBe(QuoteStatus.EXPIRED);
    // La que hizo el taller vence sin avisarle nada a la tienda.
    expect(await notices()).toHaveLength(0);
  });

  it('aceptar una con la validez cumplida da error y dice qué hacer', async () => {
    const placed = await storeOrder();
    await validUntil(placed.id, new Date(Date.now() - 3 * DAY));

    const res = await setStatus(placed.id, 'ACCEPTED').expect(400);
    expect(res.body.message).toMatch(
      /^La validez de esta cotización terminó el \d{1,2}\/\d{1,2}\/\d{4}: ya no se puede aceptar\. Volvela a borrador y enviala de nuevo/,
    );
    expect(await statusOf(placed.id)).toBe(QuoteStatus.SENT);
    expect(await notices()).toHaveLength(0);
    // No suma al compromiso del mes del cliente.
    expect(await prisma.customerMonthlyVolume.count({ where: { customerId } })).toBe(0);
  });

  it('vuelta a borrador y enviada de nuevo, sale con los precios del día y se acepta', async () => {
    const placed = await storeOrder();
    const before = await prisma.quote.findUniqueOrThrow({
      where: { id: placed.id },
      include: { items: true },
    });
    await validUntil(placed.id, new Date(Date.now() - 3 * DAY));
    expect(await expiry.expireDue(new Date())).toBe(1);
    // Desde que se cotizó, la categoría subió su markup.
    await prisma.category.update({ where: { id: fx.categoryId }, data: { baseMarkupPct: 120 } });

    await setStatus(placed.id, 'DRAFT').expect(200);
    const resent = await setStatus(placed.id, 'SENT').expect(200);

    // El mismo precio que da hoy una cotización nueva, más alto que el de antes.
    const today = await quotes.create(
      {
        customerId,
        customerName: '',
        channelId: fx.channelId,
        withInvoice: true,
        items: [{ type: 'PRODUCT', productId: fx.productId, quantity: 3 }],
      },
      fx.userId,
    );
    expect(resent.body.total).toBe(today.total);
    expect(resent.body.items[0].unitPrice).toBe(today.items[0]!.unitPrice);
    expect(resent.body.total).toBeGreaterThan(Number(before.total));
    // Con 15 días hábiles nuevos desde hoy.
    const renewed = new Date(resent.body.validUntil);
    expect(isValidityOver(renewed, new Date())).toBe(false);
    expect(renewed.getTime()).toBeGreaterThan(Date.now() + 14 * DAY);
    // El renglón es el mismo, con sus colores.
    const after = await prisma.quote.findUniqueOrThrow({
      where: { id: placed.id },
      include: { items: true },
    });
    expect(after.items.map((i) => [i.id, i.filamentOverrides])).toEqual(
      before.items.map((i) => [i.id, i.filamentOverrides]),
    );
    // La tienda recibe el total nuevo al reenviarla, y la auditoría guarda los dos.
    expect((await notices()).map((e) => e.payload)).toEqual([
      expect.objectContaining({ status: 'EXPIRED', totalCents: placed.totalCents }),
      expect.objectContaining({ status: 'DRAFT', totalCents: placed.totalCents }),
      expect.objectContaining({ status: 'SENT', totalCents: Math.round(today.total * 100) }),
    ]);
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: {
        entityId: placed.id,
        action: 'status-change',
        after: { path: ['status'], equals: 'SENT' },
      },
    });
    expect(audit.before).toMatchObject({ status: 'DRAFT', total: Number(before.total) });
    expect(audit.after).toMatchObject({ status: 'SENT', total: today.total });

    await setStatus(placed.id, 'ACCEPTED').expect(200);
  });

  it('una a medida se recalcula con su misma composición', async () => {
    const payload: AdhocItemPayload = {
      pieces: [{ name: 'Cuerpo', filamentId: fx.filamentId, grams: 40, printMinutes: 60 }],
      materials: [{ materialId: fx.materialId, quantity: 2 }],
      assemblyMinutes: 10,
      managementMinutes: 5,
      designMinutes: 30,
    };
    const items = [{ type: 'ADHOC' as const, description: 'Soporte', quantity: 4, payload }];
    const quote = await sentQuote(items);
    await validUntil(quote.id, new Date(Date.now() - 3 * DAY));
    await setStatus(quote.id, 'DRAFT').expect(200);
    // El filamento subió de precio.
    await prisma.supplierMaterial.updateMany({
      where: { materialId: fx.filamentId },
      data: { price: 30_000 },
    });

    const resent = await setStatus(quote.id, 'SENT').expect(200);

    const today = await quotes.create(
      { customerName: 'Cliente test', channelId: fx.channelId, items },
      fx.userId,
    );
    expect(resent.body.total).toBe(today.total);
    expect(resent.body.total).toBeGreaterThan(quote.total);
    expect(resent.body.items[0].adhocPayload).toMatchObject({
      pieces: [expect.objectContaining({ grams: 40, filamentName: 'PLA test' })],
      designMinutes: 30,
      designSurcharge: today.items[0]!.adhocPayload!.designSurcharge,
    });
  });

  it('una enviada con la validez vigente se reenvía sin tocar los precios', async () => {
    const placed = await storeOrder();
    const before = await prisma.quote.findUniqueOrThrow({ where: { id: placed.id } });
    await prisma.category.update({ where: { id: fx.categoryId }, data: { baseMarkupPct: 120 } });

    await setStatus(placed.id, 'DRAFT').expect(200);
    const resent = await setStatus(placed.id, 'SENT').expect(200);

    expect(resent.body.total).toBe(Number(before.total));
    expect(resent.body.validUntil).toBe(before.validUntil!.toISOString());
  });
});
