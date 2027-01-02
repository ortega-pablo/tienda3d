import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { CustomerType, PrismaClient, QuoteType } from '@prisma/client';
import * as argon2 from 'argon2';
import request from 'supertest';
import type { QuoteDto } from '@tienda3d/shared';
import { AppModule } from '@/app.module';
import { HttpExceptionFilter } from '@/common/filters/http-exception.filter';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { PrismaService } from '@/common/prisma/prisma.service';
import { AuthService } from '@/modules/auth/auth.service';
import { ProductionsService } from '@/modules/productions/productions.service';
import { QuotesService } from '@/modules/quotes/quotes.service';
import { TEST_DATABASE_URL } from '../../../test/db-url';
import { listenForTests, seedFixtures, truncateAll, type Fixtures } from '../../../test/harness';

const MIGRATION = join(
  __dirname,
  '../../../prisma/migrations/20261219050000_costos_y_margenes_por_renglon/migration.sql',
);
const PERMISSION = 'pricing:margins:read';

type Role = 'admin' | 'operator' | 'viewer';
const PASSWORD = 'clave-de-prueba';
const SIN_PERMISO = ['operator', 'viewer'] as const;

/** Los campos de costo, ganancia o markup que puede traer una respuesta. */
const MARGIN_KEYS = new Set([
  'unitCost',
  'unitProfit',
  'appliedMarkupPct',
  'customMarkupPct',
  'markupPct',
  'profit',
  'profitPerUnit',
  'baseProfit',
  'targetMarkupPct',
  'effectiveMarginPct',
  'fabricationPrice',
  'otherMaterialsWithReplenishment',
  'totalCost',
  'costWithProvisions',
  'totalCostSnapshot',
]);

/** Los campos de costo, ganancia o markup que aparecen, a cualquier profundidad. */
function marginKeys(value: unknown, found = new Set<string>()): string[] {
  if (Array.isArray(value)) value.forEach((v) => marginKeys(v, found));
  else if (value && typeof value === 'object') {
    for (const [key, v] of Object.entries(value)) {
      if (MARGIN_KEYS.has(key)) found.add(key);
      marginKeys(v, found);
    }
  }
  return [...found].sort();
}

/**
 * F25·7 (D26 ampliada): el costo, la ganancia y el markup los ve solo quien
 * tiene "Ver costos y márgenes", en el detalle y la vista previa de una
 * cotización, en los precios de un producto y de un cliente, en el costeo de un
 * producto, en la producción y en el tablero. Se le aplica la migración a una
 * base sembrada y se entra con cada rol de sistema por el login real.
 */
describe('[int] Costo, ganancia y markup por renglón según el rol (F25·7)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const tokens = {} as Record<Role, string>;
  let fx: Fixtures;
  let specialId: string;
  let productQuoteId: string;
  let keychainQuoteId: string;
  let productionId: string;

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

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    // Igual que main.ts: la autenticación es un guard global.
    app.useGlobalGuards(new JwtAuthGuard(app.get(Reflector)));
    app.useGlobalFilters(new HttpExceptionFilter());
    await listenForTests(app);
    prisma = app.get(PrismaService);

    await truncateAll(prisma);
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

    // Escalas de la categoría, para que los precios tengan markup y ganancia por escala.
    await prisma.categoryPriceTier.createMany({
      data: [
        {
          categoryId: fx.categoryId,
          channelId: fx.channelId,
          minQty: 1,
          maxQty: 9,
          markupPct: 100,
        },
        {
          categoryId: fx.categoryId,
          channelId: fx.channelId,
          minQty: 10,
          maxQty: null,
          markupPct: 50,
        },
      ],
    });

    // Un cliente especial con su markup propio: la cotización guarda la foto.
    ({ id: specialId } = await prisma.customer.create({
      data: {
        name: 'Regalería Sur',
        type: CustomerType.SPECIAL,
        allowedProducts: { create: [{ productId: fx.productId, customMarkupPct: 80 }] },
      },
    }));
    ({ id: productQuoteId } = await app.get(QuotesService).create(
      {
        customerId: specialId,
        customerName: '',
        channelId: fx.channelId,
        items: [{ type: 'PRODUCT', productId: fx.productId, quantity: 3 }],
      },
      fx.userId,
    ));

    // Un llavero de antes de F24: guarda el markup de su escala ("(markup 80%)").
    ({ id: keychainQuoteId } = await prisma.quote.create({
      data: {
        code: 'R-2025-0001',
        type: QuoteType.ADHOC,
        customerName: 'Mostrador',
        channelId: fx.channelId,
        withInvoice: true,
        subtotal: 6_000,
        total: 6_000,
        items: {
          create: [
            {
              description: 'Llaveros',
              quantity: 20,
              unitCost: 120,
              unitPrice: 300,
              unitProfit: 96,
              lineTotal: 6_000,
              adhocPayload: {
                templateKind: 'KEYCHAIN',
                pricingBase: 'BATCH',
                tierLabel: '5-24',
                appliedMarkupPct: 80,
                batchSize: 5,
                pieces: [{ name: 'Placa', grams: 20, printMinutes: 60, filamentId: fx.filamentId }],
                materials: [],
                assemblyMinutes: 1,
                managementMinutes: 1,
              },
            },
          ],
        },
      },
    }));

    ({ id: productionId } = await app
      .get(ProductionsService)
      .create({ productId: fx.productId, quantity: 4 }, fx.userId));
  });

  afterAll(async () => {
    await app.close();
  });

  it('la migración describe todo lo que cubre el permiso y no cambia quién lo tiene', async () => {
    const permission = await prisma.permission.findUniqueOrThrow({
      where: { key: PERMISSION },
      include: { roles: { include: { role: true } } },
    });
    expect(permission.description).toMatch(
      /^Ver costos y márgenes: el costo, la ganancia y el markup de las cotizaciones, los productos, los clientes y la producción/,
    );
    expect(permission.roles.map((rp) => rp.role.name)).toEqual(['admin']);
  });

  describe('el detalle de una cotización', () => {
    it('el operador y el de solo lectura no reciben costo, ganancia ni markup', async () => {
      for (const id of [productQuoteId, keychainQuoteId]) {
        const admin = (await as('admin').get(`/quotes/${id}`).expect(200)).body as QuoteDto;
        for (const role of SIN_PERMISO) {
          const quote = (await as(role).get(`/quotes/${id}`).expect(200)).body as QuoteDto;
          expect(marginKeys(quote)).toEqual([]);
          // Los precios, los mismos que ve el admin.
          expect(quote.total).toBe(admin.total);
          expect(quote.items.map((i) => [i.unitPrice, i.lineTotal])).toEqual(
            admin.items.map((i) => [i.unitPrice, i.lineTotal]),
          );
          expect(quote.items.map((i) => i.pricingBreakdown)).toEqual([null]);
        }
      }
    });

    it('el admin recibe el costo, la ganancia y el markup de cada renglón', async () => {
      const product = (await as('admin').get(`/quotes/${productQuoteId}`).expect(200))
        .body as QuoteDto;
      const [item] = product.items;
      expect(item!.unitCost).toBeGreaterThan(0);
      expect(item!.unitProfit).toBeGreaterThan(0);
      expect(item!.pricingBreakdown).not.toBeNull();
      expect(product.customerProfileSnapshot?.productOverrides).toEqual([
        expect.objectContaining({ productId: fx.productId, customMarkupPct: 80 }),
      ]);

      const keychain = (await as('admin').get(`/quotes/${keychainQuoteId}`).expect(200))
        .body as QuoteDto;
      expect(keychain.items[0]).toMatchObject({
        unitCost: 120,
        unitProfit: 96,
        adhocPayload: expect.objectContaining({ appliedMarkupPct: 80 }),
      });
    });
  });

  describe('los precios de un cliente y de un producto', () => {
    const paths = () => [
      `/customers/${specialId}/products/${fx.productId}/prices`,
      `/products/${fx.productId}/prices`,
    ];
    const finalPrices = (body: { channels: Array<{ tiers: Array<{ line: object }> }> }) =>
      body.channels.flatMap((c) =>
        c.tiers.map((t) => (t.line as { finalPrice: number }).finalPrice),
      );

    it('el operador y el de solo lectura reciben los precios sin costo, ganancia ni markup', async () => {
      for (const path of paths()) {
        const admin = (await as('admin').get(path).expect(200)).body;
        expect(finalPrices(admin)).toHaveLength(2);
        for (const role of SIN_PERMISO) {
          const prices = (await as(role).get(path).expect(200)).body;
          expect(marginKeys(prices)).toEqual([]);
          expect(finalPrices(prices)).toEqual(finalPrices(admin));
        }
      }
    });

    it('el admin recibe el costo, la ganancia y el markup', async () => {
      const prices = (
        await as('admin').get(`/customers/${specialId}/products/${fx.productId}/prices`).expect(200)
      ).body;
      // El markup propio del cliente especial pisa el de las escalas.
      expect(prices).toMatchObject({ targetMarkupPct: 80, profitPerUnit: expect.any(Number) });
      expect(prices.totalCost).toBeGreaterThan(0);
      expect(prices.channels[0].tiers[0].line).toMatchObject({
        markupPct: 80,
        profit: expect.any(Number),
      });
    });
  });

  describe('el costeo de un producto', () => {
    it('el operador y el de solo lectura reciben 403', async () => {
      for (const role of SIN_PERMISO) {
        await as(role).get(`/products/${fx.productId}/cost`).expect(403);
        await as(role).post(`/products/${fx.productId}/cost`, {}).expect(403);
      }
      // El de una pieza a medida, igual (el de solo lectura no cotiza).
      await as('operator')
        .post('/quotes/adhoc-cost', {
          payload: {
            pieces: [{ name: 'Pieza', grams: 10, printMinutes: 30, filamentId: fx.filamentId }],
            materials: [],
            assemblyMinutes: 0,
            managementMinutes: 0,
          },
        })
        .expect(403);
    });

    it('el admin lo recibe', async () => {
      const cost = (await as('admin').get(`/products/${fx.productId}/cost`).expect(200)).body;
      expect(cost.totalCost).toBeGreaterThan(0);
      expect(cost.fabricationPrice).toBeGreaterThan(0);
    });
  });

  describe('al cotizar', () => {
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

    it('el operador ve la vista previa y la tabla de llaveros sin costo, ganancia ni markup', async () => {
      const preview = (
        await as('operator')
          .post('/quotes/preview-item', { channelId: fx.channelId, item: item() })
          .expect(201)
      ).body;
      expect(Object.keys(preview).sort()).toEqual([
        'designSurcharge',
        'lineTotal',
        'unitPrice',
        'warnings',
      ]);

      const matrix = (
        await as('operator')
          .post('/quotes/keychain-matrix', { channelId: fx.channelId, payload: keychainPayload() })
          .expect(201)
      ).body;
      expect(matrix.tiers.length).toBeGreaterThan(0);
      expect(marginKeys(matrix)).toEqual([]);
    });

    it('el admin ve el costo y la ganancia de la vista previa y el markup de cada escala', async () => {
      const preview = (
        await as('admin')
          .post('/quotes/preview-item', { channelId: fx.channelId, item: item() })
          .expect(201)
      ).body;
      expect(preview.unitCost).toBeGreaterThan(0);
      expect(preview.unitProfit).toBeGreaterThan(0);

      const matrix = (
        await as('admin')
          .post('/quotes/keychain-matrix', { channelId: fx.channelId, payload: keychainPayload() })
          .expect(201)
      ).body;
      expect(matrix.tiers[0]).toHaveProperty('markupPct', 100);
    });

    it('la cotización que crea el operador y su cambio de estado le llegan sin costo ni ganancia', async () => {
      const created = (
        await as('operator')
          .post('/quotes', { customerName: 'Mostrador', channelId: fx.channelId, items: [item()] })
          .expect(201)
      ).body as QuoteDto;
      expect(created.items).toHaveLength(1);
      expect(marginKeys(created)).toEqual([]);

      const sent = (
        await as('operator').patch(`/quotes/${created.id}/status`, { status: 'SENT' }).expect(200)
      ).body as QuoteDto;
      expect(sent.status).toBe('SENT');
      expect(marginKeys(sent)).toEqual([]);
    });
  });

  describe('la producción y el tablero', () => {
    it('el operador y el de solo lectura no reciben el costo de las órdenes', async () => {
      for (const role of SIN_PERMISO) {
        const list = (await as(role).get('/productions').expect(200)).body;
        expect(list).toHaveLength(1);
        expect(marginKeys(list)).toEqual([]);

        const order = (await as(role).get(`/productions/${productionId}`).expect(200)).body;
        expect(order.quantity).toBe(4);
        expect(marginKeys(order)).toEqual([]);

        const kpis = (await as(role).get('/reports/dashboard').expect(200)).body;
        expect(kpis.productionsThisMonth).toEqual({ count: 1 });
      }
    });

    it('el admin recibe el costo de las órdenes y el del mes', async () => {
      const order = (await as('admin').get(`/productions/${productionId}`).expect(200)).body;
      expect(order.totalCostSnapshot).toBeGreaterThan(0);

      const kpis = (await as('admin').get('/reports/dashboard').expect(200)).body;
      expect(kpis.productionsThisMonth).toEqual({
        count: 1,
        totalCost: order.totalCostSnapshot,
      });
    });
  });
});
