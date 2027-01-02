import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { HttpExceptionFilter } from '@/common/filters/http-exception.filter';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import {
  generateIntegrationKey,
  INTEGRATION_SCOPES,
} from '@/common/integration-auth/integration-keys';
import { PrismaService } from '@/common/prisma/prisma.service';
import { StorageService } from '@/common/storage/storage.service';
import { AppModule } from '@/app.module';
import {
  accessTokenWith,
  listenForTests,
  seedFixtures,
  truncateAll,
  type Fixtures,
} from '../../../test/harness';
import { integrationCall, multipart } from '../../../test/integration-client';

/**
 * F15·3: las solicitudes de personalización en el panel. Se miran, cambian de
 * estado, se descarga su archivo y de una sale una cotización a medida
 * vinculada a la solicitud y al cliente.
 */
describe('[int] Solicitudes de personalización en el panel', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let base: string;
  let fx: Fixtures;
  let key: string;
  let token: string;

  beforeAll(async () => {
    base = await mkdtemp(join(tmpdir(), 'web-quote-requests-'));
    const storage = new StorageService({
      media: join(base, 'media'),
      private: join(base, 'private'),
    });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(StorageService)
      .useValue(storage)
      .compile();
    app = moduleRef.createNestApplication({ rawBody: true });
    app.useGlobalGuards(new JwtAuthGuard(app.get(Reflector)));
    app.useGlobalFilters(new HttpExceptionFilter());
    await listenForTests(app);
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
    await rm(base, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await truncateAll(prisma);
    await prisma.integrationClient.deleteMany();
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
    token = await accessTokenWith(
      app,
      ['ecommerce:orders', 'quote:create', 'quote:read'],
      fx.userId,
    );
  });

  /** Una solicitud como la entrega el sitio (F15·2). */
  const receive = async (externalId = 'qr-1', withFile = true) => {
    const { body, contentType } = await multipart(
      {
        data: JSON.stringify({
          externalId,
          customer: {
            externalId: 'web-ana',
            email: 'ana@example.com',
            firstName: 'Ana',
            lastName: 'Prueba',
            phone: '+54 9 261 555-0000',
            documentNumber: null,
          },
          idea: 'Un soporte para auriculares con mi nombre grabado.',
          requestedAt: '2026-10-29T15:00:00Z',
        }),
      },
      withFile ? { content: Buffer.from('solid soporte'), name: 'soporte.stl' } : undefined,
    );
    const res = await integrationCall(app, 'POST', '/integrations/storefront/v1/quote-requests', {
      key,
      body,
      contentType,
    }).expect(201);
    return res.body.id as string;
  };

  const http = () => request(app.getHttpServer());
  const get = (path: string, auth = token) =>
    http().get(`/web-quote-requests${path}`).set('Authorization', `Bearer ${auth}`);

  /** Una cotización a medida armada desde la solicitud, como el formulario del panel. */
  const quoteFor = (webQuoteRequestId: string, customerId?: string) =>
    http()
      .post('/quotes')
      .set('Authorization', `Bearer ${token}`)
      .send({
        customerId,
        customerName: 'Ana Prueba',
        channelId: fx.channelId,
        customerNotes: 'Un soporte para auriculares con mi nombre grabado.',
        webQuoteRequestId,
        items: [
          {
            type: 'ADHOC',
            description: 'Soporte de auriculares',
            quantity: 1,
            payload: {
              pieces: [
                { name: 'Soporte', grams: 60, printMinutes: 120, filamentId: fx.filamentId },
              ],
              materials: [],
              assemblyMinutes: 5,
              managementMinutes: 5,
            },
          },
        ],
      });
  const quoteStatus = (quoteId: string, status: string) =>
    http()
      .patch(`/quotes/${quoteId}/status`)
      .set('Authorization', `Bearer ${token}`)
      .send({ status });
  const patchRequest = (id: string, body: object) =>
    http().patch(`/web-quote-requests/${id}`).set('Authorization', `Bearer ${token}`).send(body);
  /** Los avisos de la solicitud que van al sitio, en orden. */
  const notices = async () =>
    (
      await prisma.outboxEvent.findMany({
        where: { type: 'quote_request.status_changed' },
        orderBy: { createdAt: 'asc' },
      })
    ).map((e) => e.payload as Record<string, unknown>);
  /** Una solicitud recibida, con su cotización en borrador y los avisos en cero. */
  const withDraftQuote = async () => {
    const id = await receive();
    const created = await quoteFor(id).expect(201);
    await prisma.outboxEvent.deleteMany();
    return { id, quoteId: created.body.id as string, code: created.body.code as string };
  };

  it('lista, detalle, contador de nuevas y descarga del archivo', async () => {
    const id = await receive();
    await receive('qr-2', false);

    const list = await get('').expect(200);
    expect(list.body).toHaveLength(2);
    expect((await get('/new-count').expect(200)).body).toEqual({ count: 2 });
    expect((await get('?status=QUOTED').expect(200)).body).toHaveLength(0);

    const detail = await get(`/${id}`).expect(200);
    expect(detail.body).toMatchObject({
      name: 'Ana Prueba',
      email: 'ana@example.com',
      status: 'NEW',
      hasAttachment: true,
      attachment: { name: 'soporte.stl' },
      quote: null,
    });

    const file = await get(`/${id}/attachment`)
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(file.headers['content-disposition']).toMatch(/^attachment; filename="soporte.stl"/);
    expect(file.headers['x-content-type-options']).toBe('nosniff');
    expect(file.body.toString()).toBe('solid soporte');

    const other = list.body.find((r: { id: string }) => r.id !== id);
    await get(`/${other.id}/attachment`).expect(404);
  });

  it('el admin cambia el estado y deja una nota', async () => {
    const id = await receive();
    const res = await http()
      .patch(`/web-quote-requests/${id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'IN_REVIEW', adminNote: 'Pedirle medidas.' })
      .expect(200);
    expect(res.body).toMatchObject({ status: 'IN_REVIEW', adminNote: 'Pedirle medidas.' });
    expect((await get('/new-count').expect(200)).body).toEqual({ count: 0 });
    expect(
      await prisma.auditLog.count({ where: { entity: 'WebQuoteRequest', action: 'update' } }),
    ).toBe(1);
  });

  it('cada cambio de estado le llega al sitio; la nota sola, no (F15·4)', async () => {
    const id = await receive();
    await prisma.outboxEvent.deleteMany();
    const patch = (body: object) =>
      http()
        .patch(`/web-quote-requests/${id}`)
        .set('Authorization', `Bearer ${token}`)
        .send(body)
        .expect(200);
    await patch({ status: 'IN_REVIEW' });
    await patch({ adminNote: 'Solo una nota.' });
    await patch({ status: 'IN_REVIEW' });
    await patch({ status: 'DISCARDED' });
    const sent = await prisma.outboxEvent.findMany({ orderBy: { createdAt: 'asc' } });
    expect(sent.map((e) => [e.type, e.payload])).toEqual([
      [
        'quote_request.status_changed',
        { externalId: 'qr-1', status: 'IN_REVIEW', quote: null, changedAt: expect.any(String) },
      ],
      [
        'quote_request.status_changed',
        { externalId: 'qr-1', status: 'DISCARDED', quote: null, changedAt: expect.any(String) },
      ],
    ]);
  });

  it('de una solicitud sale una cotización R-AAAA-NNNN vinculada a ella y al cliente', async () => {
    const id = await receive();
    const { customerId } = await prisma.webQuoteRequest.findUniqueOrThrow({ where: { id } });

    await prisma.outboxEvent.deleteMany();
    const created = await quoteFor(id, customerId).expect(201);
    expect(created.body.code).toMatch(/^R-\d{4}-\d{4}$/);
    expect(created.body.webQuoteRequestId).toBe(id);
    expect(await prisma.quote.findUniqueOrThrow({ where: { id: created.body.id } })).toMatchObject({
      customerId,
      status: 'DRAFT',
    });
    // En borrador, la solicitud queda En análisis, no Cotizada (F28·5, D37).
    expect(await notices()).toEqual([
      { externalId: 'qr-1', status: 'IN_REVIEW', quote: null, changedAt: expect.any(String) },
    ]);
    const detail = await get(`/${id}`).expect(200);
    expect(detail.body).toMatchObject({
      status: 'IN_REVIEW',
      quoteCode: created.body.code,
      quote: { id: created.body.id, code: created.body.code, status: 'DRAFT' },
    });
    const fromQuote = await http()
      .get(`/quotes/${created.body.id}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(fromQuote.body.webQuoteRequestId).toBe(id);

    // Una sola cotización por solicitud, y sin gastar un código.
    await quoteFor(id, customerId).expect(409);
    expect(await prisma.quote.count()).toBe(1);
    await quoteFor('no-existe').expect(404);
  });

  it('pasa a Cotizada recién al enviar su cotización, y el aviso lleva total y validez (F28·5)', async () => {
    const { id, quoteId, code } = await withDraftQuote();
    const quote = await prisma.quote.findUniqueOrThrow({ where: { id: quoteId } });

    await quoteStatus(quoteId, 'SENT').expect(200);
    expect((await get(`/${id}`).expect(200)).body).toMatchObject({
      status: 'QUOTED',
      quote: { id: quoteId, status: 'SENT' },
    });
    expect(await notices()).toEqual([
      {
        externalId: 'qr-1',
        status: 'QUOTED',
        quote: {
          code,
          status: 'SENT',
          totalCents: Math.round(Number(quote.total) * 100),
          validUntil: quote.validUntil!.toISOString(),
        },
        changedAt: expect.any(String),
      },
    ]);
    expect(Number(quote.total)).toBeGreaterThan(0);
  });

  it('vuelta a borrador sale de Cotizada; vencida o rechazada, la tienda lo sabe (F28·5)', async () => {
    const { id, quoteId } = await withDraftQuote();
    const statusOf = async () =>
      (await prisma.webQuoteRequest.findUniqueOrThrow({ where: { id } })).status;

    // Vencer un borrador que nunca se mandó: el cliente no tiene nada que ver.
    await quoteStatus(quoteId, 'EXPIRED').expect(200);
    expect(await statusOf()).toBe('IN_REVIEW');
    expect(await notices()).toEqual([]);
    await quoteStatus(quoteId, 'DRAFT').expect(200);
    expect(await notices()).toEqual([]);

    for (const step of ['SENT', 'DRAFT', 'SENT', 'EXPIRED', 'DRAFT', 'SENT', 'REJECTED']) {
      await quoteStatus(quoteId, step).expect(200);
    }
    expect(await statusOf()).toBe('QUOTED');
    const sent = await notices();
    expect(
      sent.map((n) => [n.status, (n.quote as { status: string } | null)?.status ?? null]),
    ).toEqual([
      ['QUOTED', 'SENT'],
      ['IN_REVIEW', null],
      ['QUOTED', 'SENT'],
      ['QUOTED', 'EXPIRED'],
      ['IN_REVIEW', null],
      ['QUOTED', 'SENT'],
      ['QUOTED', 'REJECTED'],
    ]);

    // Si el taller la descartó a mano, lo que siga con la cotización no le llega.
    await quoteStatus(quoteId, 'DRAFT').expect(200);
    await quoteStatus(quoteId, 'SENT').expect(200);
    await patchRequest(id, { status: 'DISCARDED' }).expect(200);
    await prisma.outboxEvent.deleteMany();
    await quoteStatus(quoteId, 'ACCEPTED').expect(200);
    expect(await statusOf()).toBe('DISCARDED');
    expect(await notices()).toEqual([]);
  });

  it('a mano no se marca Cotizada sin su cotización enviada (F28·5)', async () => {
    const bare = await receive('qr-sin-cotizacion');
    await patchRequest(bare, { status: 'QUOTED' })
      .expect(409)
      .expect(({ body }) =>
        expect(body.message).toBe('Para marcarla Cotizada, primero enviá su cotización.'),
      );

    const { id, quoteId, code } = await withDraftQuote();
    await patchRequest(id, { status: 'QUOTED' }).expect(409);
    expect(await notices()).toEqual([]);

    await quoteStatus(quoteId, 'SENT').expect(200);
    await patchRequest(id, { status: 'IN_REVIEW' }).expect(200);
    // Ya Cotizada, guardar la nota no se frena.
    await patchRequest(id, { status: 'QUOTED', adminNote: 'Se la mandamos.' }).expect(200);
    await patchRequest(id, { status: 'QUOTED', adminNote: 'Otra nota.' }).expect(200);
    const sent = await notices();
    expect(sent.map((n) => [n.status, n.quote])).toEqual([
      ['QUOTED', expect.objectContaining({ code, status: 'SENT' })],
      ['IN_REVIEW', null],
      ['QUOTED', expect.objectContaining({ code, status: 'SENT' })],
    ]);
  });

  it('el PDF de la cotización, solo para la cuenta que la pidió y con la cotización enviada (F28·5)', async () => {
    const { quoteId, code } = await withDraftQuote();
    const pdf = (account = 'web-ana', request = 'qr-1', auth = key) =>
      integrationCall(
        app,
        'GET',
        `/integrations/storefront/v1/customers/${account}/quote-requests/${request}/quote.pdf`,
        { key: auth },
      )
        .buffer(true)
        .parse((res, done) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => done(null, Buffer.concat(chunks)));
        });

    await pdf().expect(404);
    await quoteStatus(quoteId, 'SENT').expect(200);
    const res = await pdf().expect(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toBe(`attachment; filename="${code}.pdf"`);
    expect((res.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');

    // De otra cuenta, o una solicitud que no existe: 404, sin decir por qué.
    await pdf('web-otra').expect(404);
    await pdf('web-ana', 'qr-otra').expect(404);

    // Sin el alcance de lectura, 403.
    const writeOnly = generateIntegrationKey();
    await prisma.integrationClient.create({
      data: {
        name: 'solo-escritura',
        keyHash: writeOnly.hash,
        keyPrefix: writeOnly.prefix,
        scopes: ['quote-requests:write'],
      },
    });
    await pdf('web-ana', 'qr-1', writeOnly.key).expect(403);

    // Vencida, el cliente la sigue pudiendo bajar; vuelta a borrador, no.
    await quoteStatus(quoteId, 'EXPIRED').expect(200);
    await pdf().expect(200);
    await quoteStatus(quoteId, 'DRAFT').expect(200);
    await pdf().expect(404);
  });

  it('sin ecommerce:orders no se ve nada', async () => {
    const id = await receive();
    const other = await accessTokenWith(app, ['quote:read']);
    await get('', other).expect(403);
    await get(`/${id}/attachment`, other).expect(403);
  });
});
