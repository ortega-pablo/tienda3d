import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ChannelKind, CustomerType, PrismaClient } from '@prisma/client';
import * as argon2 from 'argon2';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { HttpExceptionFilter } from '@/common/filters/http-exception.filter';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { PrismaService } from '@/common/prisma/prisma.service';
import { AuthService } from '@/modules/auth/auth.service';
import { QuotesService } from '@/modules/quotes/quotes.service';
import { TEST_DATABASE_URL } from '../../../test/db-url';
import { listenForTests, seedFixtures, truncateAll, type Fixtures } from '../../../test/harness';

const MIGRATION = join(
  __dirname,
  '../../../prisma/migrations/20261218030000_precios_sin_factura/migration.sql',
);
const PERMISSION = 'pricing:no-invoice:read';

type Role = 'admin' | 'operator' | 'viewer';
const PASSWORD = 'clave-de-prueba';
const SIN_PERMISO = ['operator', 'viewer'] as const;

interface PriceBlock {
  channelKind: ChannelKind;
}
interface CatalogProduct {
  name: string;
  channelName: string | null;
  basePrice: number | null;
  tiers: unknown[];
}

/**
 * F25·3 (D27): cotizar sin factura y ver los precios de Efectivo queda para
 * quien tiene "Ver precios sin factura". Se arma una base de antes de F25·3 (el
 * permiso con la clave por nombre, en el de solo lectura y, por las dudas, en el
 * operador y en un rol propio), se le aplica la migración y se entra con cada
 * rol de sistema por el login real.
 */
describe('[int] Precios sin factura por rol de sistema (F25·3)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const tokens = {} as Record<Role, string>;
  let fx: Fixtures;
  let efectivoId: string;
  let customerId: string;
  let cashQuote: { id: string; code: string };
  let invoicedQuote: { id: string; code: string };

  const as = (role: Role) => ({
    get: (path: string) =>
      request(app.getHttpServer()).get(path).set('Authorization', `Bearer ${tokens[role]}`),
    post: (path: string, body: object) =>
      request(app.getHttpServer())
        .post(path)
        .set('Authorization', `Bearer ${tokens[role]}`)
        .send(body),
    patch: (path: string, body: object) =>
      request(app.getHttpServer())
        .patch(path)
        .set('Authorization', `Bearer ${tokens[role]}`)
        .send(body),
  });

  const grant = async (roleName: string, keys: string[]) => {
    const role = await prisma.role.findUniqueOrThrow({ where: { name: roleName } });
    const perms = await prisma.permission.findMany({ where: { key: { in: keys } } });
    await prisma.rolePermission.createMany({
      data: perms.map((p) => ({ roleId: role.id, permissionId: p.id })),
      skipDuplicates: true,
    });
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    // Igual que main.ts: la autenticación es un guard global.
    app.useGlobalGuards(new JwtAuthGuard(app.get(Reflector)));
    app.useGlobalFilters(new HttpExceptionFilter());
    await listenForTests(app);
    prisma = app.get(PrismaService);

    await truncateAll(prisma);
    // Un producto con precio y los parámetros del costeo; el seed después no
    // pisa nada y crea los canales de sistema (Efectivo incluido), los roles y
    // el admin.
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

    // Una base de antes de F25·3: el seed creaba el permiso con la clave por
    // descripción y se lo daba al de solo lectura. El operador no lo recibía,
    // pero un admin pudo dárselo cuando no controlaba nada; un rol propio lo
    // conserva.
    await prisma.permission.update({
      where: { key: PERMISSION },
      data: { description: PERMISSION },
    });
    await grant('viewer', [PERMISSION]);
    await grant('operator', [PERMISSION]);
    await prisma.role.create({ data: { name: 'supervisor', isSystem: false } });
    await grant('supervisor', [PERMISSION]);

    // La migración corre con el dueño del esquema, como `migrate deploy`, de a
    // una sentencia: Prisma no acepta varias en un mismo pedido.
    const owner = new PrismaClient({ datasources: { db: { url: TEST_DATABASE_URL } } });
    try {
      const statements = readFileSync(MIGRATION, 'utf8')
        .split('\n')
        .filter((line) => !line.trim().startsWith('--'))
        .join('\n')
        .split(';')
        .map((s) => s.trim())
        .filter(Boolean);
      for (const statement of statements) await owner.$executeRawUnsafe(statement);
    } finally {
      await owner.$disconnect();
    }

    const passwordHash = await argon2.hash(PASSWORD);
    for (const role of SIN_PERMISO) {
      const { id: roleId } = await prisma.role.findUniqueOrThrow({ where: { name: role } });
      await prisma.user.create({
        data: { email: `${role}@plastik.local`, name: role, passwordHash, roleId },
      });
    }
    const auth = app.get(AuthService);
    for (const role of ['admin', ...SIN_PERMISO] as const) {
      tokens[role] = (await auth.login(`${role}@plastik.local`, PASSWORD)).accessToken;
    }

    // El producto de los fixtures se vende con factura y en Efectivo; otro, solo
    // en Efectivo: en el catálogo de un cliente cae a ese precio.
    ({ id: efectivoId } = await prisma.channel.findUniqueOrThrow({
      where: { slug: 'efectivo' },
    }));
    await prisma.productChannel.create({
      data: { productId: fx.productId, channelId: efectivoId, isEnabled: true },
    });
    await prisma.product.create({
      data: {
        name: 'Solo efectivo',
        sku: 'PTK-TEST-000002',
        categoryId: fx.categoryId,
        assemblyMinutes: 6,
        managementMinutes: 4,
        marketingMonthly: 0,
        estimatedUnitsMonth: 1,
        pieces: {
          create: [
            { name: 'Cuerpo', grams: 30, printMinutes: 60, defaultFilamentId: fx.filamentId },
          ],
        },
        channels: { create: [{ channelId: efectivoId, isEnabled: true }] },
      },
    });
    ({ id: customerId } = await prisma.customer.create({
      data: { name: 'Regalería Sur', type: CustomerType.STANDARD },
    }));

    // Una cotización sin factura y otra con factura, de antes.
    const quotes = app.get(QuotesService);
    const quoteWith = (channelId: string, withInvoice: boolean) =>
      quotes.create(
        {
          customerId,
          customerName: '',
          channelId,
          withInvoice,
          items: [{ type: 'PRODUCT', productId: fx.productId, quantity: 2 }],
        },
        fx.userId,
      );
    cashQuote = await quoteWith(efectivoId, false);
    invoicedQuote = await quoteWith(fx.channelId, true);
  });

  afterAll(async () => {
    await app.close();
  });

  it('la migración le da nombre al permiso, lo deja en el admin y se lo saca al operador y al de solo lectura', async () => {
    const permission = await prisma.permission.findUniqueOrThrow({
      where: { key: PERMISSION },
      include: { roles: { include: { role: true } } },
    });
    expect(permission.description).toMatch(/^Ver precios sin factura/);
    expect(permission.roles.map((rp) => rp.role.name).sort()).toEqual(['admin', 'supervisor']);
  });

  describe('cotizar', () => {
    const item = () => ({ type: 'PRODUCT', productId: fx.productId, quantity: 1 });
    const keychainPayload = () => ({
      pieces: [{ name: 'Placa', grams: 20, printMinutes: 60, filamentId: fx.filamentId }],
      individualPieces: [
        { name: 'Llavero', grams: 4, printMinutes: 12, filamentId: fx.filamentId },
      ],
      materials: [],
      assemblyMinutes: 1,
      managementMinutes: 1,
    });

    it('el operador recibe 403 al cotizar, previsualizar o armar la tabla de llaveros sin factura', async () => {
      const operator = as('operator');
      await operator
        .post('/quotes', { customerName: 'Mostrador', channelId: efectivoId, items: [item()] })
        .expect(403);
      await operator
        .post('/quotes/preview-item', { channelId: efectivoId, item: item() })
        .expect(403);
      await operator
        .post('/quotes/keychain-matrix', { channelId: efectivoId, payload: keychainPayload() })
        .expect(403);
    });

    it('el operador sigue cotizando con factura', async () => {
      const operator = as('operator');
      await operator
        .post('/quotes/preview-item', { channelId: fx.channelId, item: item() })
        .expect(201);
      await operator
        .post('/quotes', {
          customerName: 'Mostrador',
          channelId: fx.channelId,
          withInvoice: true,
          items: [item()],
        })
        .expect(201);
    });

    it('el admin cotiza sin factura', async () => {
      const admin = as('admin');
      await admin.post('/quotes/preview-item', { channelId: efectivoId, item: item() }).expect(201);
      await admin
        .post('/quotes/keychain-matrix', { channelId: efectivoId, payload: keychainPayload() })
        .expect(201);
      const res = await admin
        .post('/quotes', {
          customerName: 'Mostrador',
          channelId: efectivoId,
          withInvoice: false,
          items: [item()],
        })
        .expect(201);
      expect(res.body.channelName).toBe('Efectivo');
    });
  });

  describe('precios del producto', () => {
    const kindsOf = async (role: Role, path: string) => {
      const res = await as(role).get(path).expect(200);
      return (res.body.channels as PriceBlock[]).map((c) => c.channelKind);
    };

    it('sin el permiso, el producto llega sin los precios de Efectivo', async () => {
      for (const role of SIN_PERMISO) {
        expect(await kindsOf(role, `/products/${fx.productId}/prices`)).toEqual([
          ChannelKind.DIRECT_SALE,
        ]);
        expect(
          await kindsOf(role, `/customers/${customerId}/products/${fx.productId}/prices`),
        ).toEqual([ChannelKind.DIRECT_SALE]);
      }
    });

    it('el admin ve los precios de Efectivo del producto', async () => {
      expect(await kindsOf('admin', `/products/${fx.productId}/prices`)).toEqual([
        ChannelKind.DIRECT_SALE,
        ChannelKind.CASH,
      ]);
      expect(
        await kindsOf('admin', `/customers/${customerId}/products/${fx.productId}/prices`),
      ).toEqual([ChannelKind.DIRECT_SALE, ChannelKind.CASH]);
    });
  });

  describe('catálogo de un cliente', () => {
    const productsOf = async (role: Role) => {
      const res = await as(role).get(`/customers/${customerId}/catalog`).expect(200);
      const products = res.body.products as CatalogProduct[];
      return Object.fromEntries(products.map((p) => [p.name, p]));
    };

    it('el admin ve el precio de Efectivo del producto que no tiene Venta Directa', async () => {
      const products = await productsOf('admin');
      expect(products['Solo efectivo']).toMatchObject({
        channelName: 'Efectivo',
        basePrice: expect.any(Number),
      });
    });

    it('sin el permiso, ese producto queda sin precio y el resto no cambia', async () => {
      const admin = await productsOf('admin');
      for (const role of SIN_PERMISO) {
        const products = await productsOf(role);
        expect(products['Solo efectivo']).toMatchObject({
          channelName: null,
          basePrice: null,
          tiers: [],
        });
        expect(products['Producto test']!.basePrice).toBe(admin['Producto test']!.basePrice);
        expect(products['Producto test']!.channelName).toBe('Venta Directa test');
      }
      // El PDF para el cliente sale igual, sin ese precio.
      await as('operator').get(`/customers/${customerId}/catalog.pdf`).expect(200);
    });
  });

  describe('las cotizaciones sin factura que ya existían', () => {
    const codesOf = async (role: Role, path: string) => {
      const res = await as(role).get(path).expect(200);
      return (res.body as Array<{ code: string }>).map((q) => q.code);
    };

    it('sin el permiso no aparecen en el listado ni en el historial del cliente', async () => {
      for (const role of SIN_PERMISO) {
        for (const path of ['/quotes', `/customers/${customerId}/quotes`]) {
          const codes = await codesOf(role, path);
          expect(codes).toContain(invoicedQuote.code);
          expect(codes).not.toContain(cashQuote.code);
        }
      }
    });

    it('sin el permiso, abrirla, bajar su PDF o cambiarle el estado da 403', async () => {
      for (const role of SIN_PERMISO) {
        await as(role).get(`/quotes/${cashQuote.id}`).expect(403);
      }
      const operator = as('operator');
      await operator.get(`/quotes/${cashQuote.id}/pdf`).expect(403);
      await operator.patch(`/quotes/${cashQuote.id}/status`, { status: 'SENT' }).expect(403);
      // La que es con factura la sigue abriendo.
      await operator.get(`/quotes/${invoicedQuote.id}`).expect(200);
    });

    it('sin el permiso no entran en el CSV ni en el tablero', async () => {
      const csv = await as('operator').get('/reports/quotes.csv').expect(200);
      expect(csv.text).toContain(invoicedQuote.code);
      expect(csv.text).not.toContain(cashQuote.code);

      const cashQuotes = await prisma.quote.count({
        where: { channel: { kind: ChannelKind.CASH } },
      });
      const allQuotes = await prisma.quote.count();
      for (const role of SIN_PERMISO) {
        const res = await as(role).get('/reports/dashboard').expect(200);
        expect(res.body.quotesThisMonth.count).toBe(allQuotes - cashQuotes);
      }
      const admin = await as('admin').get('/reports/dashboard').expect(200);
      expect(admin.body.quotesThisMonth.count).toBe(allQuotes);
    });

    it('el admin las ve, las abre y las exporta', async () => {
      const admin = as('admin');
      expect(await codesOf('admin', '/quotes')).toContain(cashQuote.code);
      expect(await codesOf('admin', `/customers/${customerId}/quotes`)).toContain(cashQuote.code);
      const res = await admin.get(`/quotes/${cashQuote.id}`).expect(200);
      expect(res.body.total).toEqual(expect.any(Number));
      const csv = await admin.get('/reports/quotes.csv').expect(200);
      expect(csv.text).toContain(cashQuote.code);
    });
  });
});
