import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { signRequest } from '@/common/integration-auth/event-signature';

/**
 * Llamadas a la API de integración como las hace el sitio (F29·1): con la clave
 * y firmadas con `EVENTS_SECRET_SF_TO_T3D` (el de `setup-env.ts`) sobre el
 * método, la ruta, la hora y el cuerpo crudo. La app tiene que crearse con
 * `rawBody: true`, como en main.ts.
 */
export interface IntegrationCall {
  /** La clave del sitio; sin ella no va `Authorization`. */
  key?: string;
  /** Un objeto viaja como JSON; un Buffer, tal cual, con `contentType`. */
  body?: object | Buffer;
  contentType?: string;
  idempotencyKey?: string;
  /** `false`: sin firma. Si no, lo que cambia para probar una firma vieja o ajena. */
  sign?:
    | false
    | {
        secret?: string;
        /** Segundos Unix con que se firma; por defecto, ahora. */
        timestamp?: number;
        /** Se firma este cuerpo y se manda el de `body` (un cuerpo alterado). */
        body?: string | Buffer;
      };
}

export function integrationCall(
  app: INestApplication,
  method: 'GET' | 'POST',
  path: string,
  call: IntegrationCall = {},
): request.Test {
  const body =
    call.body === undefined
      ? undefined
      : Buffer.isBuffer(call.body)
        ? call.body
        : JSON.stringify(call.body);
  const contentType =
    call.contentType ?? (body !== undefined && !Buffer.isBuffer(body) ? 'application/json' : '');

  const http = request(app.getHttpServer());
  let req = method === 'GET' ? http.get(path) : http.post(path);
  if (call.key) req = req.set('Authorization', `Bearer ${call.key}`);
  if (contentType) req = req.set('Content-Type', contentType);
  if (call.idempotencyKey) req = req.set('Idempotency-Key', call.idempotencyKey);
  if (call.sign !== false) {
    const options = call.sign ?? {};
    const timestamp = options.timestamp ?? Math.floor(Date.now() / 1000);
    const signature = signRequest(
      options.secret ?? process.env.EVENTS_SECRET_SF_TO_T3D!,
      timestamp,
      {
        method,
        path,
        contentType,
        idempotencyKey: call.idempotencyKey,
        body: options.body ?? body ?? '',
      },
    );
    req = req.set('X-TP-Timestamp', String(timestamp)).set('X-TP-Signature', signature);
  }
  return body === undefined ? req : req.send(body);
}

/** Un multipart como el que arma el worker del sitio, en bytes, para firmarlo. */
export async function multipart(
  fields: Record<string, string>,
  file?: { field?: string; content: Buffer; name: string; type?: string },
): Promise<{ body: Buffer; contentType: string }> {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  if (file) {
    form.append(
      file.field ?? 'attachment',
      new Blob([new Uint8Array(file.content)], { type: file.type ?? 'application/octet-stream' }),
      file.name,
    );
  }
  const encoded = new Request('http://localhost/', { method: 'POST', body: form });
  return {
    body: Buffer.from(await encoded.arrayBuffer()),
    contentType: encoded.headers.get('content-type')!,
  };
}
