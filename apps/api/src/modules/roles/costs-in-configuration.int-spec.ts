import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { CustomerType, PrismaClient, StockMovementType } from '@prisma/client';
import * as argon2 from 'argon2';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { HttpExceptionFilter } from '@/common/filters/http-exception.filter';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { PrismaService } from '@/common/prisma/prisma.service';
import { AuthService } from '@/modules/auth/auth.service';
import { TEST_DATABASE_URL } from '../../../test/db-url';
import { accessTokenWith, seedFixtures, truncateAll, type Fixtures } from '../../../test/harness';

const MIGRATION = join(
  __dirname,
  '../../../prisma/migrations/20261219060000_costos_y_margenes_en_la_configuracion/migration.sql',
);
const PERMISSION = 'pricing:margins:read';

type Role = 'admin' | 'operator' | 'viewer';
const PASSWORD = 'clave-de-prueba';
const SIN_PERMISO = ['operator', 'viewer'] as const;

/** Los campos de markup o de costo de la configuración y de los insumos. */
const COST_KEYS = new Set([
  'baseMarkupPct',
  'markupPct',
  'acquisitionCost',
  'residualValue',
  'annualMaintenance',
  'customMarkupPct',
  'currentPrice',
  'replenishmentMarkupPct',
  'unitCost',
  'stockValue',
]);

/** Los parámetros de costo: mano de obra, energía, recargos, markup por defecto y diseño. */
const COST_PARAMETERS = [
  'kwh_cost',
  'labor_hour_cost',
  'design_hour_cost',
  'contingency_pct',
  'reinvestment_pct',
  'labor_markup_pct',
  'kwh_markup_pct',
  'adhoc_default_markup_pct',
];

/** Los campos de markup o de costo que aparecen, a cualquier profundidad. */
function costKeys(value: unknown, found = new Set<string>()): string[] {
  if (Array.isArray(value)) value.forEach((v) => costKeys(v, found));
  else if (value && typeof value === 'object') {
    for (const [key, v] of Object.entries(value)) {
      if (COST_KEYS.has(key)) found.add(key);
      costKeys(v, found);
    }
  }
  return [...found].sort();
}

/**
 * F25·8 (D26 ampliada otra vez): sin "Ver costos y márgenes" no se ven ni se
 * cargan los markups y parámetros de costo de la configuración (categorías,
 * llaveros, parámetros, equipos, el markup de un cliente especial) ni el costo
 * de los insumos (precio vigente, historial, costo de los movimientos, valor en
 * stock y CSV). El operador sigue cotizando, dando de alta sin esos valores y
 * moviendo stock por cantidad. Se le aplica la migración a una base sembrada y
 * se entra con cada rol de sistema por el login real.
 */
describe('[int] Markups y costos de la configuración y de los insumos según el rol (F25·8)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const tokens = {} as Record<Role, string>;
  let fx: Fixtures;
  let machineId: string;
  let specialId: string;
  let supplierId: string;
  let priceId: string;
  let keychainTierId: string;

  const as = (role: Role) => {
    const auth = (r: request.Test) => r.set('Authorization', `Bearer ${tokens[role]}`);
    const server = () => request(app.getHttpServer());
    return {
      get: (path: string) => auth(server().get(path)),
      post: (path: string, body: object = {}) => auth(server().post(path)).send(body),
      patch: (path: string, body: object = {}) => auth(server().patch(path)).send(body),
      put: (path: string, body: object) => auth(server().put(path)).send(body),
      delete: (path: string) => auth(server().delete(path)),
    };
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    // Igual que main.ts: la autenticación es un guard global.
    app.useGlobalGuards(new JwtAuthGuard(app.get(Reflector)));
    app.useGlobalFilters(new HttpExceptionFilter());
    // Un solo servidor en 127.0.0.1 para toda la suite: son muchos pedidos, y si
    // supertest abre un puerto al azar por pedido, en macOS puede caer en uno
    // que otro proceso ya escucha en 127.0.0.1 y el pedido le llega a ese (404).
    await app.listen(0, '127.0.0.1');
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

    // Escalas de la categoría, con su markup.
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

    // Un cliente especial con su markup propio para el producto.
    ({ id: specialId } = await prisma.customer.create({
      data: {
        name: 'Regalería Sur',
        type: CustomerType.SPECIAL,
        allowedProducts: { create: [{ productId: fx.productId, customMarkupPct: 80 }] },
      },
    }));

    // Un ingreso con su costo unitario, como los que guarda la base.
    await prisma.stockMovement.create({
      data: {
        materialId: fx.materialId,
        type: StockMovementType.IN,
        quantity: 20,
        unitCost: 45,
        notes: 'Compra',
        createdById: fx.userId,
      },
    });

    ({ id: machineId } = await prisma.machine.findFirstOrThrow({ where: { isActive: true } }));
    ({ id: priceId, supplierId } = await prisma.supplierMaterial.findFirstOrThrow({
      where: { materialId: fx.materialId, isCurrent: true },
    }));
    ({ id: keychainTierId } = await prisma.keychainScaleTier.findUniqueOrThrow({
      where: { minQty: 1 },
    }));
  });

  afterAll(async () => {
    await app.close();
  });

  it('la migración describe todo lo que cubre el permiso y no cambia quién lo tiene', async () => {
    const permission = await prisma.permission.findUniqueOrThrow({
      where: { key: PERMISSION },
      include: { roles: { include: { role: true } } },
    });
    expect(permission.description).toMatch(/^Ver costos y márgenes: /);
    expect(permission.description).toMatch(
      /los markups y parámetros de costo de la configuración y el costo de los insumos$/,
    );
    expect(permission.roles.map((rp) => rp.role.name)).toEqual(['admin']);
  });

  describe('el operador y el de solo lectura no reciben los markups ni los costos', () => {
    it('de las categorías: ni el markup base ni el de las escalas', async () => {
      for (const role of SIN_PERMISO) {
        for (const path of [
          '/categories',
          '/categories?flat=true',
          `/categories/${fx.categoryId}`,
        ]) {
          const body = (await as(role).get(path).expect(200)).body;
          expect(costKeys(body)).toEqual([]);
        }
        const tiers = (
          await as(role)
            .get(`/categories/${fx.categoryId}/tiers?channelId=${fx.channelId}`)
            .expect(200)
        ).body;
        // Los tramos los sigue viendo, como en los precios del producto.
        expect(tiers.tiers.map((t: { minQty: number }) => t.minQty)).toEqual([1, 10]);
        expect(costKeys(tiers)).toEqual([]);
      }
    });

    it('de la configuración: ni el markup de los llaveros, ni los parámetros de costo, ni la hora-máquina', async () => {
      const tiers = (await as('operator').get('/keychain-scale-tiers').expect(200)).body;
      expect(tiers).toHaveLength(5);
      expect(costKeys(tiers)).toEqual([]);

      // El cotizador de llaveros y Canales reciben lo que leen, sin los de costo.
      const params = (await as('operator').get('/parameters').expect(200)).body as Array<{
        key: string;
      }>;
      const keys = params.map((p) => p.key);
      expect(keys).toEqual(
        expect.arrayContaining([
          'keychain_batch_size',
          'direct_sale_commission_pct',
          'unified_regime_pct',
        ]),
      );
      expect(keys.filter((k) => COST_PARAMETERS.includes(k))).toEqual([]);
      await as('operator').get('/parameters/machine-hour').expect(403);

      // El de solo lectura no entra a Parámetros (F25·1).
      for (const path of ['/parameters', '/parameters/machine-hour', '/keychain-scale-tiers']) {
        await as('viewer').get(path).expect(403);
      }
    });

    it('de los equipos: ni su costo ni la hora-máquina', async () => {
      for (const role of SIN_PERMISO) {
        const machines = (await as(role).get('/machines').expect(200)).body;
        expect(machines[0]).toMatchObject({ powerW: 260, annualUsageHours: 2000 });
        expect(costKeys(machines)).toEqual([]);
        await as(role).get('/machines/active/hour-cost').expect(403);
      }
    });

    it('del cliente especial: ni el markup propio de sus productos', async () => {
      for (const role of SIN_PERMISO) {
        const customer = (await as(role).get(`/customers/${specialId}`).expect(200)).body;
        expect(customer.productOverrides).toEqual([
          expect.objectContaining({ productId: fx.productId }),
        ]);
        expect(costKeys(customer)).toEqual([]);
      }
    });

    it('de los insumos: ni el precio vigente, ni el historial, ni el costo de los movimientos, ni el valor en stock', async () => {
      for (const role of SIN_PERMISO) {
        for (const path of ['/materials', `/materials/${fx.materialId}`]) {
          const body = (await as(role).get(path).expect(200)).body;
          expect(costKeys(body)).toEqual([]);
        }
        await as(role).get(`/materials/${fx.materialId}/prices`).expect(403);

        const movements = (
          await as(role).get(`/stock-movements?materialId=${fx.materialId}`).expect(200)
        ).body;
        expect(movements.length).toBeGreaterThan(0);
        expect(costKeys(movements)).toEqual([]);

        const kpis = (await as(role).get('/reports/dashboard').expect(200)).body;
        expect(costKeys(kpis)).toEqual([]);

        const csv = (await as(role).get('/reports/stock-snapshot.csv').expect(200)).text;
        const header = csv.split('\n')[0]!.split(',');
        expect(header).toContain('Stock');
        expect(header).not.toContain('PrecioVigente');
        expect(header).not.toContain('ValorEnStock');
      }
    });
  });

  describe('el operador y el de solo lectura reciben 403 al modificarlos', () => {
    it('y no se guarda nada', async () => {
      const tiers = [
        { minQty: 1, maxQty: 9, markupPct: 90 },
        { minQty: 10, maxQty: null, markupPct: 40 },
      ];
      for (const role of SIN_PERMISO) {
        const r = as(role);
        await r.patch(`/categories/${fx.categoryId}`, { baseMarkupPct: 70 }).expect(403);
        await r.post('/categories', { name: 'Con markup', baseMarkupPct: 50 }).expect(403);
        await r
          .put(`/categories/${fx.categoryId}/tiers`, { channelId: fx.channelId, tiers })
          .expect(403);
        await r.patch(`/keychain-scale-tiers/${keychainTierId}`, { markupPct: 110 }).expect(403);
        await r.patch('/parameters', { values: { labor_hour_cost: '1' } }).expect(403);
        await r.patch(`/machines/${machineId}`, { acquisitionCost: 1 }).expect(403);
        await r
          .post('/machines', {
            name: 'Otra',
            acquisitionCost: 1,
            residualValue: 0,
            usefulLifeHours: 1000,
            powerW: 100,
            annualMaintenance: 0,
            annualUsageHours: 1000,
          })
          .expect(403);
        await r
          .post(`/customers/${specialId}/products`, {
            productId: fx.productId,
            customMarkupPct: 10,
          })
          .expect(403);
        await r.post(`/materials/${fx.materialId}/prices`, { supplierId, price: 1 }).expect(403);
        await r.patch(`/materials/${fx.materialId}/prices/${priceId}/current`).expect(403);
        await r.delete(`/materials/${fx.materialId}/prices/${priceId}`).expect(403);
        await r.patch(`/materials/${fx.materialId}`, { replenishmentMarkupPct: 1 }).expect(403);
        await r
          .post('/materials', {
            name: 'Con recargo',
            type: 'HARDWARE',
            unit: 'UNIT',
            replenishmentMarkupPct: 30,
          })
          .expect(403);
      }

      const category = await prisma.category.findUniqueOrThrow({ where: { id: fx.categoryId } });
      expect(Number(category.baseMarkupPct)).toBe(60);
      const categoryTiers = await prisma.categoryPriceTier.findMany({
        where: { categoryId: fx.categoryId },
        orderBy: { minQty: 'asc' },
      });
      expect(categoryTiers.map((t) => Number(t.markupPct))).toEqual([100, 50]);
      const tier = await prisma.keychainScaleTier.findUniqueOrThrow({
        where: { id: keychainTierId },
      });
      expect(Number(tier.markupPct)).toBe(100);
      const labor = await prisma.globalParam.findUniqueOrThrow({
        where: { key: 'labor_hour_cost' },
      });
      expect(labor.value).toBe('5000');
      const machine = await prisma.machine.findUniqueOrThrow({ where: { id: machineId } });
      expect(Number(machine.acquisitionCost)).toBe(1_400_000);
      expect(await prisma.machine.count()).toBe(1);
      const override = await prisma.customerProduct.findUniqueOrThrow({
        where: { customerId_productId: { customerId: specialId, productId: fx.productId } },
      });
      expect(Number(override.customMarkupPct)).toBe(80);
      const prices = await prisma.supplierMaterial.findMany({
        where: { materialId: fx.materialId },
      });
      expect(prices.map((p) => [p.id, Number(p.price), p.isCurrent])).toEqual([
        [priceId, 50, true],
      ]);
      const material = await prisma.material.findUniqueOrThrow({ where: { id: fx.materialId } });
      expect(Number(material.replenishmentMarkupPct)).toBe(15);
      expect(await prisma.category.count({ where: { name: 'Con markup' } })).toBe(0);
      expect(await prisma.material.count({ where: { name: 'Con recargo' } })).toBe(0);
    });

    it('un rol armado con parameter:write y sin el permiso cambia los parámetros de precio, no los de costo', async () => {
      const token = await accessTokenWith(app, ['parameter:read', 'parameter:write']);
      const patch = (values: Record<string, string>) =>
        request(app.getHttpServer())
          .patch('/parameters')
          .set('Authorization', `Bearer ${token}`)
          .send({ values });

      await patch({ price_rounding_step: '100', labor_hour_cost: '1' }).expect(403);
      expect(
        (await prisma.globalParam.findUniqueOrThrow({ where: { key: 'price_rounding_step' } }))
          .value,
      ).toBe('50');

      const params = (await patch({ price_rounding_step: '100' }).expect(200)).body as Array<{
        key: string;
        value: string;
      }>;
      expect(params.find((p) => p.key === 'price_rounding_step')?.value).toBe('100');
      expect(params.filter((p) => COST_PARAMETERS.includes(p.key))).toEqual([]);
      await patch({ price_rounding_step: '50' }).expect(200);
    });
  });

  describe('el operador sigue trabajando', () => {
    const keychainPayload = () => ({
      pieces: [{ name: 'Placa', grams: 15, printMinutes: 75, filamentId: fx.filamentId }],
      individualPieces: [
        { name: 'Llavero', grams: 5, printMinutes: 35, filamentId: fx.filamentId },
      ],
      materials: [{ materialId: fx.materialId, quantity: 1 }],
      assemblyMinutes: 2,
      managementMinutes: 2,
      templateKind: 'KEYCHAIN',
    });

    it('cotiza un producto y llaveros', async () => {
      const operator = as('operator');
      const product = (
        await operator
          .post('/quotes', {
            customerName: 'Mostrador',
            channelId: fx.channelId,
            items: [{ type: 'PRODUCT', productId: fx.productId, quantity: 3 }],
          })
          .expect(201)
      ).body;
      expect(product.total).toBeGreaterThan(0);

      // La tabla de precios por escala, sin el markup de cada una.
      const matrix = (
        await operator
          .post('/quotes/keychain-matrix', { channelId: fx.channelId, payload: keychainPayload() })
          .expect(201)
      ).body;
      expect(matrix.tiers).toHaveLength(5);
      expect(costKeys(matrix)).toEqual([]);

      const keychains = (
        await operator
          .post('/quotes', {
            customerName: 'Mostrador',
            channelId: fx.channelId,
            items: [
              {
                type: 'ADHOC',
                description: 'Llaveros personalizados',
                quantity: 37,
                payload: keychainPayload(),
              },
            ],
          })
          .expect(201)
      ).body;
      expect(keychains.items).toHaveLength(1);
      expect(keychains.total).toBeGreaterThan(0);
    });

    it('da de alta una categoría, un insumo y un cliente especial sin esos valores', async () => {
      const operator = as('operator');
      const category = (
        await operator
          .post('/categories', { name: 'Llaveros grabados', parentId: fx.categoryId })
          .expect(201)
      ).body;
      expect(costKeys(category)).toEqual([]);
      await operator.patch(`/categories/${category.id}`, { notes: 'Para eventos' }).expect(200);
      const stored = await prisma.category.findUniqueOrThrow({ where: { id: category.id } });
      // Sin markup base, hereda el del padre hasta que lo cargue quien tiene el permiso.
      expect(stored.baseMarkupPct).toBeNull();

      const material = (
        await operator
          .post('/materials', { name: 'Argolla', type: 'HARDWARE', unit: 'UNIT', minStock: 10 })
          .expect(201)
      ).body;
      expect(costKeys(material)).toEqual([]);
      await operator.patch(`/materials/${material.id}`, { minStock: 20 }).expect(200);

      const customer = (
        await operator.post('/customers', { name: 'Kiosco Norte', type: 'SPECIAL' }).expect(201)
      ).body;
      const assigned = (
        await operator
          .post(`/customers/${customer.id}/products`, { productId: fx.productId })
          .expect(201)
      ).body;
      expect(assigned.productOverrides).toEqual([
        expect.objectContaining({ productId: fx.productId }),
      ]);
      expect(costKeys(assigned)).toEqual([]);
      const override = await prisma.customerProduct.findUniqueOrThrow({
        where: { customerId_productId: { customerId: customer.id, productId: fx.productId } },
      });
      expect(override.customMarkupPct).toBeNull();

      // Del equipo edita lo que no es costo.
      const machine = (
        await operator.patch(`/machines/${machineId}`, { name: 'A1 del taller' }).expect(200)
      ).body;
      expect(machine.name).toBe('A1 del taller');
      expect(costKeys(machine)).toEqual([]);
    });

    it('registra un movimiento de stock por cantidad', async () => {
      const before = await prisma.material.findUniqueOrThrow({ where: { id: fx.materialId } });
      const material = (
        await as('operator')
          .post(`/materials/${fx.materialId}/stock-adjust`, { delta: 10, notes: 'Compra' })
          .expect(201)
      ).body;
      expect(material.currentStock).toBe(Number(before.currentStock) + 10);
      expect(costKeys(material)).toEqual([]);

      const [last] = (
        await as('operator').get(`/stock-movements?materialId=${fx.materialId}`).expect(200)
      ).body;
      expect(last).toMatchObject({ type: 'ADJUSTMENT', quantity: 10, notes: 'Compra' });
      // El precio del insumo no cambia.
      const prices = await prisma.supplierMaterial.findMany({
        where: { materialId: fx.materialId },
      });
      expect(prices.map((p) => Number(p.price))).toEqual([50]);
    });
  });

  describe('el admin', () => {
    it('recibe los markups y los costos', async () => {
      const admin = as('admin');
      const category = (await admin.get(`/categories/${fx.categoryId}`).expect(200)).body;
      expect(category.baseMarkupPct).toBe(60);
      const tiers = (
        await admin.get(`/categories/${fx.categoryId}/tiers?channelId=${fx.channelId}`).expect(200)
      ).body;
      expect(tiers.tiers.map((t: { markupPct: number }) => t.markupPct)).toEqual([100, 50]);

      const keychainTiers = (await admin.get('/keychain-scale-tiers').expect(200)).body;
      expect(keychainTiers[0]).toMatchObject({ minQty: 1, markupPct: 100 });
      const params = (await admin.get('/parameters').expect(200)).body as Array<{ key: string }>;
      expect(params.map((p) => p.key)).toEqual(expect.arrayContaining(COST_PARAMETERS));
      const hour = (await admin.get('/parameters/machine-hour').expect(200)).body;
      expect(hour.total).toBeGreaterThan(0);

      const machines = (await admin.get('/machines').expect(200)).body;
      expect(machines[0]).toMatchObject({ acquisitionCost: 1_400_000, annualMaintenance: 80_000 });
      await admin.get('/machines/active/hour-cost').expect(200);

      const customer = (await admin.get(`/customers/${specialId}`).expect(200)).body;
      expect(customer.productOverrides).toEqual([
        expect.objectContaining({ productId: fx.productId, customMarkupPct: 80 }),
      ]);

      const material = (await admin.get(`/materials/${fx.materialId}`).expect(200)).body;
      expect(material).toMatchObject({
        replenishmentMarkupPct: 15,
        currentPrice: expect.objectContaining({ price: 50 }),
      });
      const history = (await admin.get(`/materials/${fx.materialId}/prices`).expect(200)).body;
      expect(history).toHaveLength(1);
      const movements = (
        await admin.get(`/stock-movements?materialId=${fx.materialId}`).expect(200)
      ).body as Array<{ unitCost: number | null }>;
      expect(movements.map((m) => m.unitCost)).toContain(45);

      const kpis = (await admin.get('/reports/dashboard').expect(200)).body;
      expect(kpis.stockValue).toBeGreaterThan(0);
      const csv = (await admin.get('/reports/stock-snapshot.csv').expect(200)).text;
      expect(csv.split('\n')[0]!.split(',')).toEqual(
        expect.arrayContaining(['PrecioVigente', 'ValorEnStock']),
      );
    });

    it('los modifica', async () => {
      const admin = as('admin');
      const category = (
        await admin.patch(`/categories/${fx.categoryId}`, { baseMarkupPct: 70 }).expect(200)
      ).body;
      expect(category.baseMarkupPct).toBe(70);
      await admin
        .put(`/categories/${fx.categoryId}/tiers`, {
          channelId: fx.channelId,
          tiers: [
            { minQty: 1, maxQty: 9, markupPct: 90 },
            { minQty: 10, maxQty: null, markupPct: 40 },
          ],
        })
        .expect(200);
      await admin.patch(`/keychain-scale-tiers/${keychainTierId}`, { markupPct: 110 }).expect(200);
      await admin.patch('/parameters', { values: { labor_hour_cost: '5500' } }).expect(200);
      const machine = (
        await admin.patch(`/machines/${machineId}`, { acquisitionCost: 1_500_000 }).expect(200)
      ).body;
      expect(machine.acquisitionCost).toBe(1_500_000);
      const customer = (
        await admin
          .post(`/customers/${specialId}/products`, {
            productId: fx.productId,
            customMarkupPct: 90,
          })
          .expect(201)
      ).body;
      expect(customer.productOverrides[0].customMarkupPct).toBe(90);
      await admin
        .post(`/materials/${fx.materialId}/prices`, { supplierId, price: 60, setCurrent: true })
        .expect(201);
      const material = (
        await admin.patch(`/materials/${fx.materialId}`, { replenishmentMarkupPct: 20 }).expect(200)
      ).body;
      expect(material).toMatchObject({
        replenishmentMarkupPct: 20,
        currentPrice: expect.objectContaining({ price: 60 }),
      });

      const tiers = await prisma.categoryPriceTier.findMany({
        where: { categoryId: fx.categoryId },
        orderBy: { minQty: 'asc' },
      });
      expect(tiers.map((t) => Number(t.markupPct))).toEqual([90, 40]);
      const tier = await prisma.keychainScaleTier.findUniqueOrThrow({
        where: { id: keychainTierId },
      });
      expect(Number(tier.markupPct)).toBe(110);
      const labor = await prisma.globalParam.findUniqueOrThrow({
        where: { key: 'labor_hour_cost' },
      });
      expect(labor.value).toBe('5500');
    });
  });
});
