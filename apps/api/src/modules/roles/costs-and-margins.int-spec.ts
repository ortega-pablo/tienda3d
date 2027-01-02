import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { CustomerType, PrismaClient } from '@prisma/client';
import * as argon2 from 'argon2';
import request from 'supertest';
import type { QuoteDto } from '@tienda3d/shared';
import { AppModule } from '@/app.module';
import { HttpExceptionFilter } from '@/common/filters/http-exception.filter';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { PrismaService } from '@/common/prisma/prisma.service';
import { AuthService } from '@/modules/auth/auth.service';
import { QuotesService } from '@/modules/quotes/quotes.service';
import { TEST_DATABASE_URL } from '../../../test/db-url';
import { listenForTests, seedFixtures, truncateAll } from '../../../test/harness';

const MIGRATION = join(
  __dirname,
  '../../../prisma/migrations/20261218020000_costos_y_margenes/migration.sql',
);
const PERMISSION = 'pricing:margins:read';

type Role = 'admin' | 'operator' | 'viewer';
const PASSWORD = 'clave-de-prueba';

/** El cuerpo de un PDF, entero. */
const binary = (req: request.Test) =>
  req.buffer(true).parse((r, done) => {
    const chunks: Buffer[] = [];
    r.on('data', (c: Buffer) => chunks.push(c));
    r.on('end', () => done(null, Buffer.concat(chunks)));
  });

/**
 * F25·2 (D26): el desglose de una cotización y el markup y la ganancia del
 * catálogo de un cliente los ve solo quien tiene "Ver costos y márgenes". Se
 * arma una base de antes de F25·2 (el seed sin el permiso), se le aplica la
 * migración y se entra con cada rol de sistema por el login real.
 */
describe('[int] Costos y márgenes por rol de sistema (F25·2)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const tokens = {} as Record<Role, string>;
  let quoteId: string;
  let customerId: string;

  const get = (role: Role, path: string) =>
    request(app.getHttpServer()).get(path).set('Authorization', `Bearer ${tokens[role]}`);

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
    // pisa nada y crea los roles de sistema y el admin.
    const fx = await seedFixtures(prisma);
    execSync('npx tsx prisma/seed.ts', {
      env: {
        ...process.env,
        DATABASE_URL: TEST_DATABASE_URL,
        SEED_ADMIN_EMAIL: 'admin@plastik.local',
        SEED_ADMIN_PASSWORD: PASSWORD,
      },
      stdio: 'pipe',
    });

    // Una base de antes de F25·2: el permiso no existía.
    await prisma.permission.delete({ where: { key: PERMISSION } });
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
    for (const role of ['operator', 'viewer'] as const) {
      const { id: roleId } = await prisma.role.findUniqueOrThrow({ where: { name: role } });
      await prisma.user.create({
        data: { email: `${role}@plastik.local`, name: role, passwordHash, roleId },
      });
    }
    const auth = app.get(AuthService);
    for (const role of ['admin', 'operator', 'viewer'] as const) {
      tokens[role] = (await auth.login(`${role}@plastik.local`, PASSWORD)).accessToken;
    }

    // Escala de la categoría, para que el catálogo tenga markup y ganancia por escala.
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
    const quote = await app.get(QuotesService).create(
      {
        customerName: 'Cliente test',
        channelId: fx.channelId,
        items: [{ type: 'PRODUCT', productId: fx.productId, quantity: 2 }],
      },
      fx.userId,
    );
    quoteId = quote.id;
    ({ id: customerId } = await prisma.customer.create({
      data: { name: 'Regalería Sur', type: CustomerType.STANDARD },
    }));
  });

  afterAll(async () => {
    await app.close();
  });

  it('la migración crea el permiso con su nombre y se lo da solo al admin', async () => {
    const permission = await prisma.permission.findUniqueOrThrow({
      where: { key: PERMISSION },
      include: { roles: { include: { role: true } } },
    });
    expect(permission.description).toMatch(/^Ver costos y márgenes/);
    expect(permission.roles.map((rp) => rp.role.name)).toEqual(['admin']);
  });

  it('el operador y el de solo lectura no reciben el desglose de una cotización', async () => {
    for (const role of ['operator', 'viewer'] as const) {
      const res = await get(role, `/quotes/${quoteId}`).expect(200);
      const items = (res.body as QuoteDto).items;
      expect(items).toHaveLength(1);
      expect(items.map((i) => i.pricingBreakdown)).toEqual([null]);
    }
  });

  it('el admin recibe el desglose de una cotización', async () => {
    const res = await get('admin', `/quotes/${quoteId}`).expect(200);
    const [item] = (res.body as QuoteDto).items;
    expect(item!.pricingBreakdown).toMatchObject({
      cost: expect.objectContaining({ fabricationPrice: expect.any(Number) }),
      price: expect.objectContaining({ markupPct: expect.any(Number) }),
    });
  });

  it('el operador y el de solo lectura reciben 403 al pedir el PDF interno del catálogo', async () => {
    for (const role of ['operator', 'viewer'] as const) {
      await get(role, `/customers/${customerId}/catalog.pdf?showMargins=true`).expect(403);
      // La versión para el cliente la siguen bajando.
      const res = await binary(get(role, `/customers/${customerId}/catalog.pdf`)).expect(200);
      expect((res.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    }
  });

  it('el admin baja el PDF interno del catálogo', async () => {
    const res = await binary(
      get('admin', `/customers/${customerId}/catalog.pdf?showMargins=true`),
    ).expect(200);
    expect(res.headers['content-disposition']).toMatch(/-interno\.pdf"$/);
    expect((res.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
  });

  it('el catálogo de un cliente llega sin markup ni ganancia a quien no tiene el permiso', async () => {
    const tiersOf = async (role: Role) => {
      const res = await get(role, `/customers/${customerId}/catalog`).expect(200);
      const [product] = res.body.products;
      return { product, tiers: product.tiers as Array<Record<string, unknown>> };
    };

    const admin = await tiersOf('admin');
    expect(admin.tiers).toHaveLength(2);
    expect(admin.tiers[0]).toEqual(
      expect.objectContaining({ markupPct: 100, profit: expect.any(Number) }),
    );
    expect(admin.product).toHaveProperty('baseProfit');

    for (const role of ['operator', 'viewer'] as const) {
      const { product, tiers } = await tiersOf(role);
      expect(tiers.map((t) => Object.keys(t).sort())).toEqual([
        ['finalPrice', 'maxQty', 'minQty'],
        ['finalPrice', 'maxQty', 'minQty'],
      ]);
      expect(tiers.map((t) => t.finalPrice)).toEqual(admin.tiers.map((t) => t.finalPrice));
      expect(product).not.toHaveProperty('baseProfit');
    }
  });
});
