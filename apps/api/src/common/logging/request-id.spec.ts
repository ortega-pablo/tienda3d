import type { IncomingMessage, ServerResponse } from 'node:http';
import { currentRequestId, requestContext, requestId } from './request-id';

function call(header?: string) {
  const req = {
    headers: header === undefined ? {} : { 'x-request-id': header },
  } as IncomingMessage;
  const setHeader = jest.fn();
  const id = requestId(req, { setHeader } as unknown as ServerResponse);
  return { id, setHeader };
}

describe('requestId', () => {
  it('usa el x-request-id que llega y lo devuelve en la respuesta', () => {
    const { id, setHeader } = call('prueba-123');
    expect(id).toBe('prueba-123');
    expect(setHeader).toHaveBeenCalledWith('x-request-id', 'prueba-123');
  });

  it('genera uno si no llega', () => {
    const { id } = call();
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('descarta un id con caracteres que ensuciarían los logs', () => {
    expect(call('abc\n{"nivel":"falso"}').id).not.toContain('falso');
    expect(call('x'.repeat(200)).id).toHaveLength(36);
  });
});

describe('currentRequestId (F29·2)', () => {
  const res = {} as ServerResponse;

  it('fuera de un request no hay id', () => {
    expect(currentRequestId()).toBeNull();
  });

  it('dentro de uno da el id que le puso pino-http, aunque se lo ponga después', async () => {
    const req = { headers: {} } as IncomingMessage & { id?: unknown };
    const seen = await new Promise<Array<string | null>>((resolve) => {
      requestContext(req, res, () => {
        const before = currentRequestId();
        req.id = 'prueba-123';
        // Sigue disponible en lo asincrónico que arranca el request.
        void Promise.resolve()
          .then(() => new Promise((r) => setTimeout(r, 1)))
          .then(() => resolve([before, currentRequestId()]));
      });
    });
    expect(seen).toEqual([null, 'prueba-123']);
    expect(currentRequestId()).toBeNull();
  });

  it('dos requests a la vez no se mezclan', async () => {
    const inside = (id: string) =>
      new Promise<string | null>((resolve) => {
        const req = { headers: {}, id } as unknown as IncomingMessage;
        requestContext(req, res, () => setTimeout(() => resolve(currentRequestId()), 5));
      });
    expect(await Promise.all([inside('uno'), inside('dos')])).toEqual(['uno', 'dos']);
  });
});
