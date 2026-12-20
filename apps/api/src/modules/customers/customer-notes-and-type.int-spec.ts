import { execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { CustomerSource, CustomerType } from '@prisma/client';
import {
  customerFormValues,
  customerSaveBody,
  type CustomerFormSource,
  type CustomerFormValues,
} from '@tienda3d/shared';
import * as argon2 from 'argon2';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { HttpExceptionFilter } from '@/common/filters/http-exception.filter';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import {
  generateIntegrationKey,
  INTEGRATION_SCOPES,
} from '@/common/integration-auth/integration-keys';
import { PrismaService } from '@/common/prisma/prisma.service';
import { AuthService } from '@/modules/auth/auth.service';
import { TEST_DATABASE_URL } from '../../../test/db-url';
import { seedFixtures, truncateAll, type Fixtures } from '../../../test/harness';
import { integrationCall } from '../../../test/integration-client';

type Role = 'admin' | 'operator';
const PASSWORD = 'clave-de-prueba';

/** Si el rol tiene "Habilitar el catálogo en la tienda" (F25·4), como lo pregunta el panel. */
const CAN_STORE_CATALOG: Record<Role, boolean> = { admin: true, operator: false };

/**
 * F27·5: guardar la ficha de un cliente no le borra las notas, y un cliente que
 * llegó de la tienda como estándar pasa a mayorista desde la ficha. Cada test
 * guarda la ficha como el panel: lee `GET /customers/:id`, arma los valores con
 * `customerFormValues`, cambia lo que cambiaría quien la edita y manda lo que
 * arma `customerSaveBody`. Se entra por el login real con el operador, que no
 * tiene "Ver costos y márgenes" ni "Habilitar el catálogo en la tienda", y con
 * el admin, que tiene los dos.
 */
describe('[int] La ficha del cliente conserva sus notas y su tipo (F27·5)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let fx: Fixtures;
  let storeKey: string;
  const tokens = {} as Record<Role, string>;

  const as = (role: Role) => {
    const auth = (r: request.Test) => r.set('Authorization', `Bearer ${tokens[role]}`);
    const server = () => request(app.getHttpServer());
    return {
      get: (path: string) => auth(server().get(path)),
      post: (path: string, body: object) => auth(server().post(path)).send(body),
      patch: (path: string, body: object) => auth(server().patch(path)).send(body),
    };
  };

  /** Guarda la ficha como el panel: con lo que trae la API y el cambio de quien la edita. */
  const saveFile = async (
    role: Role,
    id: string,
    change: (values: CustomerFormValues) => CustomerFormValues,
  ) => {
    const { body } = await as(role).get(`/customers/${id}`).expect(200);
    const values = change(customerFormValues(body as CustomerFormSource));
    return as(role).patch(
      `/customers/${id}`,
      customerSaveBody(values, { canStoreCatalog: CAN_STORE_CATALOG[role] }),
    );
  };

  /** Una cuenta nueva de la tienda: entra a Clientes como estándar de origen web (F13·8). */
  const storeAccount = (externalId: string, email: string, phone = '+54 9 261 555-0000') =>
    integrationCall(app, 'POST', '/integrations/storefront/v1/customers', {
      key: storeKey,
      idempotencyKey: randomUUID(),
      body: {
        externalId,
        email,
        firstName: 'Ana',
        lastName: 'Prueba',
        phone,
        documentNumber: null,
      },
    }).expect(201);

  const stored = (id: string) => prisma.customer.findUniqueOrThrow({ where: { id } });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ rawBody: true });
    // Igual que main.ts: la autenticación es un guard global.
    app.useGlobalGuards(new JwtAuthGuard(app.get(Reflector)));
    app.useGlobalFilters(new HttpExceptionFilter());
    // Un solo servidor en 127.0.0.1 para toda la suite: si supertest abre un
    // puerto al azar por pedido, en macOS puede caer en uno que otro proceso ya
    // escucha y el pedido le llega a ese (404).
    await app.listen(0, '127.0.0.1');
    prisma = app.get(PrismaService);

    await truncateAll(prisma);
    await prisma.integrationClient.deleteMany();
    await prisma.inboundEvent.deleteMany();
    fx = await seedFixtures(prisma);
    execSync('npx tsx prisma/seed.ts', {
      env: {
        ...process.env,
        DATABASE_URL: TEST_DATABASE_URL,
        SEED_ADMIN_EMAIL: 'admin@plastik.local',
        SEED_ADMIN_PASSWORD: PASSWORD,
      },
      stdio: 'pipe',
    });

    const { id: roleId } = await prisma.role.findUniqueOrThrow({ where: { name: 'operator' } });
    await prisma.user.create({
      data: {
        email: 'operator@plastik.local',
        name: 'operator',
        passwordHash: await argon2.hash(PASSWORD),
        roleId,
      },
    });
    const auth = app.get(AuthService);
    for (const role of ['admin', 'operator'] as const) {
      tokens[role] = (await auth.login(`${role}@plastik.local`, PASSWORD)).accessToken;
    }

    const generated = generateIntegrationKey();
    await prisma.integrationClient.create({
      data: {
        name: 'storefront',
        keyHash: generated.hash,
        keyPrefix: generated.prefix,
        scopes: [...INTEGRATION_SCOPES],
      },
    });
    storeKey = generated.key;
  });

  afterAll(async () => {
    await prisma.integrationClient.deleteMany();
    await prisma.inboundEvent.deleteMany();
    await app.close();
  });

  describe('las notas', () => {
    it('vienen en la ficha y guardarla sin tocarlas las conserva', async () => {
      const notes = 'Paga a 30 días.\nRetira los jueves por la tarde.';
      const { id } = await prisma.customer.create({
        data: { name: 'Regalería Sur', type: CustomerType.WHOLESALE, notes },
      });

      const file = await as('operator').get(`/customers/${id}`).expect(200);
      expect(file.body.notes).toBe(notes);

      const res = await saveFile('operator', id, (v) => ({ ...v, phone: '261 555 0101' }));
      expect(res.status).toBe(200);
      expect(res.body.notes).toBe(notes);
      expect(await stored(id)).toMatchObject({ notes, phone: '261 555 0101' });
    });

    it('se editan desde la ficha y, vacías, se borran', async () => {
      const { id } = await prisma.customer.create({
        data: { name: 'Librería Norte', type: CustomerType.CONSIGNMENT, notes: 'Paga a 30 días.' },
      });

      const edited = await saveFile('operator', id, (v) => ({ ...v, notes: 'Paga a 60 días.' }));
      expect(edited.status).toBe(200);
      expect((await stored(id)).notes).toBe('Paga a 60 días.');

      const emptied = await saveFile('operator', id, (v) => ({ ...v, notes: '' }));
      expect(emptied.status).toBe(200);
      expect((await stored(id)).notes).toBeNull();
    });

    it('el operador guarda la ficha de un especial sin pisar su markup propio (F25·8)', async () => {
      const { id } = await prisma.customer.create({
        data: {
          name: 'Bazar Oeste',
          type: CustomerType.SPECIAL,
          notes: 'Lleva logo propio.',
          allowedProducts: { create: [{ productId: fx.productId, customMarkupPct: 80 }] },
        },
      });

      const res = await saveFile('operator', id, (v) => ({ ...v, name: 'Bazar Oeste SRL' }));
      expect(res.status).toBe(200);
      expect(res.body.productOverrides[0]).not.toHaveProperty('customMarkupPct');
      expect(await stored(id)).toMatchObject({
        name: 'Bazar Oeste SRL',
        notes: 'Lleva logo propio.',
      });
      const override = await prisma.customerProduct.findUniqueOrThrow({
        where: { customerId_productId: { customerId: id, productId: fx.productId } },
      });
      expect(Number(override.customMarkupPct)).toBe(80);
    });
  });

  describe('el tipo', () => {
    it('un cliente estándar de la tienda pasa a mayorista desde la ficha', async () => {
      const { customerId } = (await storeAccount('web-ana', 'ana.prueba@example.com')).body as {
        customerId: string;
      };
      const before = await as('operator').get(`/customers/${customerId}`).expect(200);
      expect(before.body).toMatchObject({
        type: CustomerType.STANDARD,
        source: CustomerSource.WEB,
      });

      const res = await saveFile('operator', customerId, (v) => ({
        ...v,
        type: 'WHOLESALE',
        notes: 'Mayorista desde diciembre.',
      }));
      expect(res.status).toBe(200);
      expect(res.body.type).toBe(CustomerType.WHOLESALE);
      expect(await stored(customerId)).toMatchObject({
        type: CustomerType.WHOLESALE,
        source: CustomerSource.WEB,
        externalId: 'web-ana',
        name: 'Ana Prueba',
        notes: 'Mayorista desde diciembre.',
      });

      // Ya es mayorista: se le asocia una categoría con su piso y se le cotiza.
      await as('operator')
        .post(`/customers/${customerId}/commitments`, { categoryId: fx.categoryId, minTierQty: 10 })
        .expect(201);
      const quote = await as('operator')
        .post('/quotes', {
          customerId,
          channelId: fx.channelId,
          items: [{ type: 'PRODUCT', productId: fx.productId, quantity: 1 }],
        })
        .expect(201);
      // La foto del cliente de la cotización no lleva sus notas.
      const { customerProfileSnapshot } = await prisma.quote.findUniqueOrThrow({
        where: { id: quote.body.id },
      });
      expect(customerProfileSnapshot).toMatchObject({ type: CustomerType.WHOLESALE });
      expect(customerProfileSnapshot).not.toHaveProperty('notes');

      // Que la tienda vuelva a mandar la cuenta no le cambia el tipo ni las notas.
      await storeAccount('web-ana', 'ana.prueba@example.com', '+54 9 261 444-1111');
      expect(await stored(customerId)).toMatchObject({
        type: CustomerType.WHOLESALE,
        phone: '+54 9 261 444-1111',
        notes: 'Mayorista desde diciembre.',
      });
    });

    it('el admin lo pasa a mayorista y le abre el catálogo en la tienda en la misma ficha', async () => {
      const { customerId } = (await storeAccount('web-bruno', 'bruno.prueba@example.com')).body as {
        customerId: string;
      };
      const access = () =>
        integrationCall(
          app,
          'GET',
          '/integrations/storefront/v1/customers/web-bruno/catalog-access',
          {
            key: storeKey,
          },
        ).expect(200);
      expect((await access()).body).toEqual({ enabled: false });

      const res = await saveFile('admin', customerId, (v) => ({
        ...v,
        type: 'WHOLESALE',
        hasPortalAccess: true,
      }));
      expect(res.status).toBe(200);
      expect(await stored(customerId)).toMatchObject({
        type: CustomerType.WHOLESALE,
        hasPortalAccess: true,
      });
      expect((await access()).body).toEqual({ enabled: true });
    });
  });
});
