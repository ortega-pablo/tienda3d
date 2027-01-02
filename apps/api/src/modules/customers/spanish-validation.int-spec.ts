import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { HttpExceptionFilter } from '@/common/filters/http-exception.filter';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { PrismaService } from '@/common/prisma/prisma.service';
import { accessTokenWith, listenForTests, seedFixtures, truncateAll } from '../../../test/harness';

interface Issue {
  path: string;
  message: string;
}

const LONG_NAME = 'x'.repeat(161);

/**
 * F27·21: los demás datos de un cliente o un proveedor mal cargados se avisan
 * en castellano y con el nombre del campo, como el email desde F27·18. Antes el
 * nombre vacío respondía "String must contain at least 1 character(s)", que el
 * panel descartaba por estar en inglés y cambiaba por un aviso genérico. Se
 * prueba por HTTP, como lo manda el panel, al crear y al editar; y el email de
 * avisos de Ajustes de la tienda, con el mensaje del de un cliente.
 */
describe('[int] Los datos mal cargados se avisan en castellano (F27·21)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let token: string;

  const send = (method: 'post' | 'patch' | 'put', path: string, body: object) =>
    request(app.getHttpServer())[method](path).set('Authorization', `Bearer ${token}`).send(body);
  const issues = (res: request.Response) => (res.body.details as { issues: Issue[] }).issues;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    // Igual que main.ts: la autenticación es un guard global.
    app.useGlobalGuards(new JwtAuthGuard(app.get(Reflector)));
    app.useGlobalFilters(new HttpExceptionFilter());
    await listenForTests(app);
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await truncateAll(prisma);
    const fx = await seedFixtures(prisma);
    token = await accessTokenWith(
      app,
      ['customer:read', 'customer:write', 'supplier:write', 'ecommerce:read', 'ecommerce:settings'],
      fx.userId,
    );
  });

  describe('clientes', () => {
    it.each([
      ['vacío', '', 'Escribí el nombre'],
      ['demasiado largo', LONG_NAME, 'El nombre puede tener hasta 160 caracteres'],
    ])(
      'crear uno con el nombre %s responde 400 en castellano y no lo crea',
      async (_c, name, msg) => {
        const res = await send('post', '/customers', { name }).expect(400);

        expect(issues(res)).toEqual([{ path: 'name', message: msg }]);
        expect(await prisma.customer.count()).toBe(0);
      },
    );

    it('crear uno sin nombre pide escribirlo', async () => {
      const res = await send('post', '/customers', { phone: '261 555 0101' }).expect(400);

      expect(issues(res)).toEqual([{ path: 'name', message: 'Escribí el nombre' }]);
    });

    it('editar uno con el nombre vacío responde 400 en castellano y no lo cambia', async () => {
      const { id } = await prisma.customer.create({ data: { name: 'Ana' } });

      const res = await send('patch', `/customers/${id}`, { name: '' }).expect(400);

      expect(issues(res)).toEqual([{ path: 'name', message: 'Escribí el nombre' }]);
      expect((await prisma.customer.findUniqueOrThrow({ where: { id } })).name).toBe('Ana');
    });

    it('los demás campos dicen cuál está mal', async () => {
      const res = await send('post', '/customers', {
        name: 'Ana',
        type: 'RETAIL',
        phone: '1'.repeat(61),
        taxId: '2'.repeat(41),
        notes: 'x'.repeat(2001),
        isActive: 'sí',
      }).expect(400);

      expect(issues(res)).toEqual([
        { path: 'type', message: 'Elegí una opción válida para el tipo' },
        { path: 'phone', message: 'El teléfono puede tener hasta 60 caracteres' },
        { path: 'taxId', message: 'El CUIT/CUIL puede tener hasta 40 caracteres' },
        { path: 'notes', message: 'Las notas pueden tener hasta 2.000 caracteres' },
        { path: 'isActive', message: 'Este dato tiene que ser sí o no' },
      ]);
      expect(await prisma.customer.count()).toBe(0);
    });

    it('con el nombre en el máximo se guarda', async () => {
      await send('post', '/customers', { name: 'x'.repeat(160) }).expect(201);

      expect(await prisma.customer.count()).toBe(1);
    });
  });

  describe('proveedores', () => {
    it.each([
      ['vacío', '', 'Escribí el nombre'],
      ['demasiado largo', LONG_NAME, 'El nombre puede tener hasta 160 caracteres'],
    ])(
      'crear uno con el nombre %s responde 400 en castellano y no lo crea',
      async (_c, name, msg) => {
        const before = await prisma.supplier.count();

        const res = await send('post', '/suppliers', { name }).expect(400);

        expect(issues(res)).toEqual([{ path: 'name', message: msg }]);
        expect(await prisma.supplier.count()).toBe(before);
      },
    );

    it('editar uno con el nombre demasiado largo responde 400 en castellano y no lo cambia', async () => {
      const { id } = await prisma.supplier.create({ data: { name: 'Filamentos SA' } });

      const res = await send('patch', `/suppliers/${id}`, { name: LONG_NAME }).expect(400);

      expect(issues(res)).toEqual([
        { path: 'name', message: 'El nombre puede tener hasta 160 caracteres' },
      ]);
      expect((await prisma.supplier.findUniqueOrThrow({ where: { id } })).name).toBe(
        'Filamentos SA',
      );
    });

    it('los demás campos dicen cuál está mal', async () => {
      const res = await send('post', '/suppliers', {
        name: 'Filamentos SA',
        contact: 'x'.repeat(161),
        phone: '1'.repeat(41),
        notes: 'x'.repeat(2001),
      }).expect(400);

      expect(issues(res)).toEqual([
        { path: 'contact', message: 'El contacto puede tener hasta 160 caracteres' },
        { path: 'phone', message: 'El teléfono puede tener hasta 40 caracteres' },
        { path: 'notes', message: 'Las notas pueden tener hasta 2.000 caracteres' },
      ]);
    });

    it('con el nombre en el máximo se guarda', async () => {
      const res = await send('post', '/suppliers', { name: 'x'.repeat(160) }).expect(201);

      expect(res.body.name).toHaveLength(160);
    });
  });

  describe('Ajustes de la tienda', () => {
    const settings = {
      shippingEnabled: true,
      shippingFlatRate: 4500,
      freeShippingFrom: null,
      pickupEnabled: true,
      pickupInstructions: '',
      notificationEmail: 'pedidos@plastik.local',
    };

    it('el email de avisos mal escrito responde 400 con el mensaje de un cliente', async () => {
      const res = await send('put', '/web-catalog/settings', {
        ...settings,
        notificationEmail: 'pedidos@',
      }).expect(400);

      expect(issues(res)).toEqual([
        { path: 'notificationEmail', message: 'Escribí un email válido' },
      ]);
      expect(await prisma.ecommerceSettings.count()).toBe(0);
    });

    it('bien escrito, o vacío, se guarda', async () => {
      await send('put', '/web-catalog/settings', settings).expect(200);
      await send('put', '/web-catalog/settings', { ...settings, notificationEmail: '' }).expect(
        200,
      );
    });
  });
});
