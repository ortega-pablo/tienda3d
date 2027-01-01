import { randomUUID } from 'node:crypto';
import type { INestApplication, INestApplicationContext } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import type { TestingModule } from '@nestjs/testing';
import { MaterialType, MaterialUnit, ChannelKind, PrismaClient, TaxMode } from '@prisma/client';
import { AppModule } from '@/app.module';
import { PrismaService } from '@/common/prisma/prisma.service';
import { SessionUsers } from '@/modules/auth/session-users';
import { TEST_DATABASE_URL } from './db-url';

/**
 * Levanta la app REAL (AppModule completo, DI incluida) contra la base de
 * tests. No se mockea nada: el punto de esta suite es que las transacciones,
 * los índices y las constraints se ejerciten de verdad.
 */
export async function bootTestApp(): Promise<{
  moduleRef: TestingModule;
  prisma: PrismaService;
  close: () => Promise<void>;
}> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  await moduleRef.init();
  const prisma = moduleRef.get(PrismaService);
  return {
    moduleRef,
    prisma,
    close: async () => {
      await moduleRef.close();
    },
  };
}

/**
 * Abre una sola vez, en 127.0.0.1 y en un puerto libre, la app HTTP de una
 * suite que prueba con supertest (F29·9). Va en el `beforeAll` en lugar de
 * `app.init()` (`listen` inicializa la app), y el `app.close()` del `afterAll`
 * cierra el servidor.
 *
 * Con la app sin abrir, supertest abre un puerto por pedido con `listen(0)` en
 * `::` y le pega a 127.0.0.1 en ese número: en macOS ese puerto de IPv4 puede
 * ser de otro proceso (un contenedor, otro `pnpm verify`) y el pedido da 404 o
 * 401. `test/supertest-guard.ts` hace fallar el pedido que lo intente.
 */
export async function listenForTests(app: INestApplication): Promise<void> {
  await app.listen(0, '127.0.0.1');
}

/** Tablas que se limpian entre tests, en orden irrelevante (CASCADE). */
const TABLES = [
  // Pedidos y solicitudes de la tienda online (F14, F15)
  'web_quote_requests',
  'web_order_events',
  'web_order_items',
  'web_orders',
  // Tienda online (F5)
  'web_variant_selections',
  'web_variants',
  'web_color_option_pieces',
  'web_color_values',
  'web_color_options',
  'web_attribute_values',
  'web_attributes',
  'web_images',
  'web_product_categories',
  'web_categories',
  'web_product_slugs',
  'web_product_members',
  'web_products',
  'web_price_history',
  'web_prices',
  'ecommerce_settings',
  'audit_logs',
  'stock_movements',
  'production_orders',
  'quote_items',
  'quotes',
  'customer_monthly_volumes',
  'monthly_closes',
  'customer_category_commitments',
  'customer_products',
  'customers',
  'product_channels',
  'product_materials',
  'product_pieces',
  'products',
  'category_price_tiers',
  'categories',
  'channels',
  'supplier_materials',
  'materials',
  'suppliers',
  'machines',
  'refresh_tokens',
  'users',
  'role_permissions',
  'roles',
  'permissions',
  'global_params',
  'keychain_scale_tiers',
  'document_counters',
];

/**
 * Vacía las tablas entre tests. Corre con el dueño de la base: la app se
 * conecta con un rol sin privilegios, que no puede hacer TRUNCATE (F2·6).
 * El parámetro se conserva para no cambiar la firma de los specs.
 */
export async function truncateAll(_prisma?: PrismaService): Promise<void> {
  const owner = new PrismaClient({ datasources: { db: { url: TEST_DATABASE_URL } } });
  try {
    await owner.$executeRawUnsafe(
      `TRUNCATE TABLE ${TABLES.map((t) => `"${t}"`).join(', ')} RESTART IDENTITY CASCADE;`,
    );
  } finally {
    await owner.$disconnect();
  }
}

export interface Fixtures {
  userId: string;
  channelId: string;
  categoryId: string;
  productId: string;
  filamentId: string;
  materialId: string;
}

/**
 * Datos mínimos para cotizar y producir: un usuario, una máquina activa, los
 * parámetros globales que lee el costeo, un filamento con precio vigente, un
 * insumo, una categoría con markup y un producto con receta.
 */
export async function seedFixtures(prisma: PrismaService): Promise<Fixtures> {
  const role = await prisma.role.create({ data: { name: 'admin-test', isSystem: false } });
  const user = await prisma.user.create({
    data: { email: 'test@plastik.local', name: 'Test', passwordHash: 'x', roleId: role.id },
  });

  await prisma.machine.create({
    data: {
      name: 'A1 test',
      isActive: true,
      acquisitionCost: 1_400_000,
      residualValue: 350_000,
      usefulLifeHours: 6_000,
      powerW: 260,
      annualMaintenance: 80_000,
      annualUsageHours: 2_000,
    },
  });

  for (const [key, value] of [
    ['kwh_cost', '303.98'],
    ['labor_hour_cost', '5000'],
    ['design_hour_cost', '7500'],
    ['contingency_pct', '5'],
    ['reinvestment_pct', '10'],
    ['unified_regime_pct', '4'],
    ['direct_sale_commission_pct', '6.5'],
    ['labor_markup_pct', '5'],
    ['kwh_markup_pct', '5'],
    ['price_rounding_step', '50'],
    ['iva_pct', '21'],
    ['keychain_batch_size', '5'],
    ['adhoc_default_markup_pct', '60'],
  ] as const) {
    await prisma.globalParam.create({ data: { key, value } });
  }

  const supplier = await prisma.supplier.create({ data: { name: 'Proveedor test' } });

  const filament = await prisma.material.create({
    data: {
      name: 'PLA test',
      type: MaterialType.FILAMENT,
      unit: MaterialUnit.KG,
      wastePct: 5,
      replenishmentMarkupPct: 15,
      currentStock: 10,
    },
  });
  await prisma.supplierMaterial.create({
    data: { materialId: filament.id, supplierId: supplier.id, price: 20_000, isCurrent: true },
  });

  const material = await prisma.material.create({
    data: {
      name: 'Anilla test',
      type: MaterialType.HARDWARE,
      unit: MaterialUnit.UNIT,
      wastePct: 0,
      replenishmentMarkupPct: 15,
      currentStock: 100,
    },
  });
  await prisma.supplierMaterial.create({
    data: { materialId: material.id, supplierId: supplier.id, price: 50, isCurrent: true },
  });

  const channel = await prisma.channel.create({
    data: {
      name: 'Venta Directa test',
      slug: 'directa-test',
      kind: ChannelKind.DIRECT_SALE,
      taxMode: TaxMode.SIMPLE,
      commissionPct: 6.5,
      unifiedRegimePct: 4,
    },
  });

  const category = await prisma.category.create({
    data: { name: 'Cat test', slug: 'cat-test', baseMarkupPct: 60 },
  });

  const product = await prisma.product.create({
    data: {
      name: 'Producto test',
      sku: 'PTK-TEST-000001',
      categoryId: category.id,
      assemblyMinutes: 6,
      managementMinutes: 4,
      marketingMonthly: 0,
      estimatedUnitsMonth: 1,
      pieces: {
        create: [{ name: 'Cuerpo', grams: 50, printMinutes: 90, defaultFilamentId: filament.id }],
      },
      materials: { create: [{ materialId: material.id, quantity: 2 }] },
      channels: { create: [{ channelId: channel.id, isEnabled: true }] },
    },
  });

  return {
    userId: user.id,
    channelId: channel.id,
    categoryId: category.id,
    productId: product.id,
    filamentId: filament.id,
    materialId: material.id,
  };
}

/**
 * Token de acceso para probar las rutas del panel con esos permisos.
 *
 * Desde F25·6 (D30) la API no confía en los permisos del token: en cada pedido
 * lee de la base si el usuario está activo y qué permisos tiene su rol. Por eso
 * se le dan al rol: con `userId`, al de ese usuario, que queda con esos y
 * ninguno más; sin él, a un usuario nuevo con un rol propio, para probar otro
 * juego de permisos en el mismo test sin tocar el del usuario principal.
 */
export async function accessTokenWith(
  app: INestApplicationContext,
  permissions: string[],
  userId?: string,
): Promise<string> {
  const prisma = app.get(PrismaService);
  const permissionIds: string[] = [];
  for (const key of permissions) {
    const permission = await prisma.permission.upsert({
      where: { key },
      create: { key },
      update: {},
    });
    permissionIds.push(permission.id);
  }

  let id = userId;
  let roleId: string;
  if (id) {
    ({ roleId } = await prisma.user.findUniqueOrThrow({ where: { id }, select: { roleId: true } }));
    await prisma.rolePermission.deleteMany({ where: { roleId } });
  } else {
    const name = `prueba-${randomUUID().slice(0, 8)}`;
    roleId = (await prisma.role.create({ data: { name } })).id;
    id = (
      await prisma.user.create({
        data: { email: `${name}@plastik.local`, name, passwordHash: 'x', roleId },
      })
    ).id;
  }
  await prisma.rolePermission.createMany({
    data: permissionIds.map((permissionId) => ({ roleId, permissionId })),
  });

  // El rol cambió por fuera de RolesService: la API tiene que volver a leerlo.
  app.get(SessionUsers).clear();
  return app.get(JwtService).sign({ sub: id });
}
