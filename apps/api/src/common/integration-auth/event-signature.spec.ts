import {
  EVENT_WINDOW_SECONDS,
  signEvent,
  signRequest,
  verifyEvent,
  verifyRequest,
  type SignedRequest,
} from './event-signature';

/**
 * Vectores de tienda-plastik-docs/tecnico/contrato-storefront-v1.md (calculados con Node y verificados
 * con openssl). El sitio prueba los mismos en storefront/tests/unit/event-signature.test.ts.
 */
const VECTORS = [
  {
    secret: 'tp-test-secret-1',
    timestamp: '1793200000',
    body: '{"event":"catalog.changed","scope":"product","ids":["lampara-trapecio"]}',
    signature: 'v1=eac227acb4424f19f7aee8e9de1e44b106e6f1731cc5930d99c79289de2e6d8c',
  },
  {
    secret: 'tp-test-secret-1',
    timestamp: '1793200000',
    body: '',
    signature: 'v1=404e8b1ad6acdb72b6a875135c22b6b580b9df16dcf8a98bce2a938d910b7550',
  },
  {
    secret: 'tp-test-secret-2',
    timestamp: '1793200123',
    body: '{"event":"order.created","externalId":"TP-000123","note":"Lámpara año"}',
    signature: 'v1=6c7224609ddf8dc81ccc5bb46c4fddc77d0552ed957311f4f3adbe86623c083b',
  },
];

describe('firma de los avisos', () => {
  it.each(VECTORS)('reproduce el vector $signature', (v) => {
    expect(signEvent(v.secret, v.timestamp, v.body)).toBe(v.signature);
    expect(
      verifyEvent({
        secrets: [v.secret],
        timestamp: v.timestamp,
        signature: v.signature,
        body: v.body,
        now: Number(v.timestamp),
      }),
    ).toEqual({ ok: true });
  });

  const v = VECTORS[0]!;
  const now = Number(v.timestamp);

  it('rechaza un cuerpo cambiado, otro secreto o una firma rota', () => {
    const base = { secrets: [v.secret], timestamp: v.timestamp, signature: v.signature, now };
    expect(verifyEvent({ ...base, body: v.body.replace('trapecio', 'lina') })).toEqual({
      ok: false,
      reason: 'bad-signature',
    });
    expect(verifyEvent({ ...base, secrets: ['otro'], body: v.body })).toEqual({
      ok: false,
      reason: 'bad-signature',
    });
    expect(verifyEvent({ ...base, signature: 'v0=abc', body: v.body })).toEqual({
      ok: false,
      reason: 'malformed',
    });
    expect(verifyEvent({ ...base, signature: undefined, body: v.body })).toEqual({
      ok: false,
      reason: 'missing',
    });
  });

  it(`acepta hasta ${EVENT_WINDOW_SECONDS} s de diferencia de reloj y rechaza más`, () => {
    const at = (delta: number) =>
      verifyEvent({
        secrets: [v.secret],
        timestamp: v.timestamp,
        signature: v.signature,
        body: v.body,
        now: now + delta,
      });
    expect(at(EVENT_WINDOW_SECONDS)).toEqual({ ok: true });
    expect(at(-EVENT_WINDOW_SECONDS)).toEqual({ ok: true });
    expect(at(EVENT_WINDOW_SECONDS + 1)).toEqual({ ok: false, reason: 'stale' });
  });

  it('durante una rotación vale cualquiera de los secretos', () => {
    expect(
      verifyEvent({
        secrets: ['secreto-nuevo', v.secret],
        timestamp: v.timestamp,
        signature: v.signature,
        body: v.body,
        now,
      }),
    ).toEqual({ ok: true });
  });
});

/**
 * Vectores de las llamadas del sitio a la API de integración (F29·1), del mismo
 * contrato: el sitio los prueba en storefront/tests/unit/event-signature.test.ts.
 */
const REQUEST_VECTORS: Array<{
  secret: string;
  timestamp: string;
  request: SignedRequest;
  signature: string;
}> = [
  {
    secret: 'tp-test-secret-1',
    timestamp: '1793200000',
    request: {
      method: 'GET',
      path: '/api/integrations/storefront/v1/customers/web-ana/catalog',
      body: '',
    },
    signature: 'v1=47e0699109df00ce49c1799ca027cacbf146a881ec25e89d265cc238245ef6de',
  },
  {
    secret: 'tp-test-secret-1',
    timestamp: '1793200000',
    request: {
      method: 'POST',
      path: '/api/integrations/storefront/v1/orders',
      contentType: 'application/json',
      body: '{"externalId":"6f1c2d3e-0000-4000-8000-000000000123","totalCents":1234500}',
    },
    signature: 'v1=53901102ad724b9448bb86b5e5d193e7d49938afdf5064e1c71e017d3c0b4fb6',
  },
  {
    secret: 'tp-test-secret-2',
    timestamp: '1793200123',
    request: {
      method: 'POST',
      path: '/api/integrations/storefront/v1/orders/6f1c2d3e-0000-4000-8000-000000000123/events',
      contentType: 'application/json',
      idempotencyKey: 'evt-000123',
      body: '{"type":"payment_alert","alert":"chargeback","message":"Contracargo en revisión","at":"2026-12-20T15:00:00.000Z"}',
    },
    signature: 'v1=822b5fc1d70a75ca08b7b740cce8c9a05969b900dcf2dfc5439c7563f30726b8',
  },
];

describe('firma de las llamadas del sitio (F29·1)', () => {
  it.each(REQUEST_VECTORS)('reproduce el vector $signature', (v) => {
    expect(signRequest(v.secret, v.timestamp, v.request)).toBe(v.signature);
    expect(
      verifyRequest({
        secrets: [v.secret],
        timestamp: v.timestamp,
        signature: v.signature,
        request: v.request,
        now: Number(v.timestamp),
      }),
    ).toEqual({ ok: true });
  });

  it('el cuerpo en bytes firma lo mismo que en texto', () => {
    const v = REQUEST_VECTORS[2]!;
    const bytes = Buffer.from(v.request.body as string, 'utf8');
    expect(signRequest(v.secret, v.timestamp, { ...v.request, body: bytes })).toBe(v.signature);
  });

  const v = REQUEST_VECTORS[2]!;
  const now = Number(v.timestamp);
  const check = (request: Partial<SignedRequest>, over: Partial<{ signature: string }> = {}) =>
    verifyRequest({
      secrets: [v.secret],
      timestamp: v.timestamp,
      signature: v.signature,
      request: { ...v.request, ...request },
      now,
      ...over,
    });

  it('rechaza otro cuerpo, método, ruta, tipo de contenido o clave de idempotencia', () => {
    const bad = { ok: false, reason: 'bad-signature' };
    expect(check({ body: (v.request.body as string).replace('revisión', 'curso') })).toEqual(bad);
    expect(check({ method: 'PUT' })).toEqual(bad);
    expect(check({ path: v.request.path.replace('000123', '000124') })).toEqual(bad);
    expect(check({ contentType: 'text/plain' })).toEqual(bad);
    expect(check({ idempotencyKey: 'evt-000124' })).toEqual(bad);
    expect(check({ idempotencyKey: undefined })).toEqual(bad);
  });

  it('sin firma, mal formada o vieja, no', () => {
    expect(check({}, { signature: undefined as unknown as string })).toEqual({
      ok: false,
      reason: 'missing',
    });
    expect(check({}, { signature: 'v1=xyz' })).toEqual({ ok: false, reason: 'malformed' });
    expect(
      verifyRequest({
        secrets: [v.secret],
        timestamp: v.timestamp,
        signature: v.signature,
        request: v.request,
        now: now + EVENT_WINDOW_SECONDS + 1,
      }),
    ).toEqual({ ok: false, reason: 'stale' });
  });

  it('una llamada no vale como aviso ni al revés', () => {
    const body = v.request.body as string;
    expect(signRequest(v.secret, v.timestamp, v.request)).not.toBe(
      signEvent(v.secret, v.timestamp, body),
    );
  });
});
