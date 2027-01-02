import { createServer, type RequestListener, type Server } from 'node:http';
import request from 'supertest';

/**
 * F29·9: el guard de `test/supertest-guard.ts` sigue puesto. Si deja de
 * cargarse, una suite que le pase a supertest la app sin abrir vuelve a dar
 * 404 o 401 sueltos en macOS en lugar de fallar siempre.
 */
describe('[int] supertest solo recibe un servidor abierto en 127.0.0.1', () => {
  const servers: Server[] = [];

  const ok: RequestListener = (_req, res) => res.end('ok');
  const server = (): Server => {
    const s = createServer(ok);
    servers.push(s);
    return s;
  };
  const listen = (s: Server, host?: string) =>
    new Promise<void>((resolve) => s.listen(0, host, resolve));

  afterAll(async () => {
    for (const s of servers.filter((s) => s.listening)) {
      await new Promise((resolve) => s.close(resolve));
    }
  });

  it('un servidor sin abrir no llega a hacer el pedido', () => {
    expect(() => request(server()).get('/')).toThrow(/servidor sin abrir/);
  });

  it('una función de Express tampoco, porque supertest le abre un servidor por pedido', () => {
    expect(() => request(ok).get('/')).toThrow(/servidor sin abrir/);
  });

  it('un servidor abierto en todas las interfaces tampoco', async () => {
    const s = server();
    await listen(s);
    expect(() => request(s).get('/')).toThrow(/abierto en .*, pero le pega a 127\.0\.0\.1/);
  });

  it('un servidor abierto en 127.0.0.1 responde', async () => {
    const s = server();
    await listen(s, '127.0.0.1');
    await request(s).get('/').expect(200, 'ok');
  });
});
