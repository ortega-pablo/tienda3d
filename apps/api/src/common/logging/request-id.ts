import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

export const REQUEST_ID_HEADER = 'x-request-id';

/** Formato aceptado para un id que viene de afuera: corto y sin caracteres que ensucien los logs. */
const VALID_ID = /^[A-Za-z0-9._:-]{1,128}$/;

/**
 * Id del request para los logs (`genReqId` de pino-http). Usa el
 * `x-request-id` que llega —del proxy del panel o del sitio— si tiene un
 * formato válido; si no, genera uno. Lo devuelve en la respuesta, así un
 * pedido se puede seguir en los logs de los dos sistemas con el mismo id.
 */
export function requestId(req: IncomingMessage, res: ServerResponse): string {
  const incoming = req.headers[REQUEST_ID_HEADER];
  const id = typeof incoming === 'string' && VALID_ID.test(incoming) ? incoming : randomUUID();
  res.setHeader(REQUEST_ID_HEADER, id);
  return id;
}

/** El request que se está atendiendo, para lo que corre mientras tanto (F29·2). */
const current = new AsyncLocalStorage<IncomingMessage & { id?: unknown }>();

/**
 * Middleware de toda la API (AppModule): deja a mano el request en curso.
 * Guarda el request y no el id porque el id se lo pone pino-http (`req.id`, con
 * `requestId`) en su propio middleware, que puede correr antes o después.
 */
export function requestContext(req: IncomingMessage, _res: ServerResponse, next: () => void): void {
  current.run(req, next);
}

/**
 * El id del request HTTP en curso: el de sus logs (`req.id`) y el que devuelve
 * en `x-request-id`. Null fuera de un request, como en las tareas programadas.
 * El outbox lo guarda con cada aviso, que lo lleva al sitio (F29·2).
 */
export function currentRequestId(): string | null {
  const id = current.getStore()?.id;
  return typeof id === 'string' ? id : null;
}
