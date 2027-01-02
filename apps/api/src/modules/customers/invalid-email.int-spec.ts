import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { INVALID_EMAIL_MESSAGE } from '@tienda3d/shared';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { HttpExceptionFilter } from '@/common/filters/http-exception.filter';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { PrismaService } from '@/common/prisma/prisma.service';
import { accessTokenWith, seedFixtures, truncateAll, type Fixtures } from '../../../test/harness';

interface Issue {
  path: string;
  message: string;
}

/** Sin el ".com": un error de tipeo común, que el campo del panel no frena. */
const TYPO = 'ana@gmail';

/**
 * F27·18: un email mal escrito en un cliente, un proveedor o una cotización
 * responde 400 con el mensaje en castellano del alta de usuario (F26·8),
 * "Escribí un email válido", en lugar del "Invalid email" de zod, que el panel
 * descartaba y cambiaba por un aviso genérico. Se prueba por HTTP, como lo
 * manda el panel, al crear y al editar.
 */
describe('[int] Un email mal escrito se avisa en castellano (F27·18)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let fx: Fixtures;
  let token: string;

  const send = (method: 'post' | 'patch', path: string, body: object) =>
    request(app.getHttpServer())[method](path).set('Authorization', `Bearer ${token}`).send(body);
  const issues = (res: request.Response) => (res.body.details as { issues: Issue[] }).issues;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    // Igual que main.ts: la autenticación es un guard global.
    app.useGlobalGuards(new JwtAuthGuard(app.get(Reflector)));
    app.useGlobalFilters(new HttpExceptionFilter());
    // Un solo servidor en 127.0.0.1 para toda la suite: si supertest abre un
    // puerto al azar por pedido, en macOS puede caer en uno que otro proceso ya
    // escucha y el pedido le llega a ese (404).
    await app.listen(0, '127.0.0.1');
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await truncateAll(prisma);
    fx = await seedFixtures(prisma);
    token = await accessTokenWith(
      app,
      ['customer:read', 'customer:write', 'supplier:write', 'quote:create'],
      fx.userId,
    );
  });

  it('el mensaje es el del alta de un usuario', () => {
    expect(INVALID_EMAIL_MESSAGE).toBe('Escribí un email válido');
  });

  describe('clientes', () => {
    it('al crear uno responde 400 en castellano y no lo crea', async () => {
      const res = await send('post', '/customers', { name: 'Ana', email: TYPO }).expect(400);

      expect(issues(res)).toEqual([{ path: 'email', message: 'Escribí un email válido' }]);
      expect(await prisma.customer.count()).toBe(0);
    });

    it('al editar uno responde 400 en castellano y no cambia su email', async () => {
      const { id } = await prisma.customer.create({
        data: { name: 'Ana', email: 'ana@gmail.com' },
      });

      const res = await send('patch', `/customers/${id}`, { email: TYPO }).expect(400);

      expect(issues(res)).toEqual([{ path: 'email', message: 'Escribí un email válido' }]);
      expect((await prisma.customer.findUniqueOrThrow({ where: { id } })).email).toBe(
        'ana@gmail.com',
      );
    });

    it('con el email bien escrito, o sin email, se guarda', async () => {
      await send('post', '/customers', { name: 'Ana', email: 'ana@gmail.com' }).expect(201);
      await send('post', '/customers', { name: 'Beto', email: null }).expect(201);

      expect(await prisma.customer.count()).toBe(2);
    });
  });

  describe('proveedores', () => {
    it('al crear uno responde 400 en castellano y no lo crea', async () => {
      const before = await prisma.supplier.count();

      const res = await send('post', '/suppliers', { name: 'Filamentos SA', email: TYPO }).expect(
        400,
      );

      expect(issues(res)).toEqual([{ path: 'email', message: 'Escribí un email válido' }]);
      expect(await prisma.supplier.count()).toBe(before);
    });

    it('al editar uno responde 400 en castellano y no cambia su email', async () => {
      const { id } = await prisma.supplier.create({
        data: { name: 'Filamentos SA', email: 'ventas@filamentos.com' },
      });

      const res = await send('patch', `/suppliers/${id}`, { email: TYPO }).expect(400);

      expect(issues(res)).toEqual([{ path: 'email', message: 'Escribí un email válido' }]);
      expect((await prisma.supplier.findUniqueOrThrow({ where: { id } })).email).toBe(
        'ventas@filamentos.com',
      );
    });

    it('con el email bien escrito se guarda', async () => {
      const res = await send('post', '/suppliers', {
        name: 'Filamentos SA',
        email: 'ventas@filamentos.com',
      }).expect(201);

      expect(res.body.email).toBe('ventas@filamentos.com');
    });
  });

  describe('cotizaciones', () => {
    const quote = (customerEmail: string) => ({
      customerName: 'Ana',
      customerEmail,
      channelId: fx.channelId,
      items: [{ type: 'PRODUCT', productId: fx.productId, quantity: 1 }],
    });

    it('al crear una responde 400 en castellano y no la crea', async () => {
      const res = await send('post', '/quotes', quote(TYPO)).expect(400);

      expect(issues(res)).toEqual([{ path: 'customerEmail', message: 'Escribí un email válido' }]);
      expect(await prisma.quote.count()).toBe(0);
    });

    it('con el email bien escrito se crea', async () => {
      const res = await send('post', '/quotes', quote('ana@gmail.com')).expect(201);

      expect(res.body.customerEmail).toBe('ana@gmail.com');
    });
  });
});
