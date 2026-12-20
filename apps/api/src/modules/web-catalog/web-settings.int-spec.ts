import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { HttpExceptionFilter } from '@/common/filters/http-exception.filter';
import { PrismaService } from '@/common/prisma/prisma.service';
import { AppModule } from '@/app.module';
import { TEST_DATABASE_URL } from '../../../test/db-url';
import { accessTokenWith, seedFixtures, truncateAll } from '../../../test/harness';

const MIGRATION = join(
  __dirname,
  '../../../prisma/migrations/20261220030000_envio_a_domicilio/migration.sql',
);

/** Lo que lee el sitio del envío y el retiro (storefront_v1.store_settings). */
type ShippingView = {
  shipping_enabled: boolean;
  shipping_flat_rate_cents: number | null;
  pickup_enabled: boolean;
};

/**
 * F5·8: las condiciones de venta se guardan en el sistema. Se prueba por HTTP
 * porque la validación (montos ≥ 0, email) está en el borde.
 */
describe('[int] PUT /web-catalog/settings', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let token: string;

  const valid = {
    shippingEnabled: true,
    shippingFlatRate: 4500,
    freeShippingFrom: 60000.5,
    pickupEnabled: true,
    pickupInstructions: 'Retiro por Palermo, de lunes a viernes.',
    notificationEmail: 'pedidos@plastik.local',
  };

  beforeAll(async () => {
    // Un solo init, como aplicación HTTP (ver materials-query.int-spec.ts).
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalGuards(new JwtAuthGuard(app.get(Reflector)));
    app.useGlobalFilters(new HttpExceptionFilter());
    // Escucha una vez en un puerto propio: si supertest abre uno al azar por
    // pedido, en macOS puede caer en uno ocupado y el pedido da 404.
    await app.listen(0, '127.0.0.1');
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await truncateAll(prisma);
    const fx = await seedFixtures(prisma);
    token = await accessTokenWith(app, ['ecommerce:read', 'ecommerce:settings'], fx.userId);
  });

  const put = (body: unknown, auth = token) =>
    request(app.getHttpServer())
      .put('/web-catalog/settings')
      .set('Authorization', `Bearer ${auth}`)
      .send(body as object);

  it('sin nada guardado devuelve los valores por defecto', async () => {
    const res = await request(app.getHttpServer())
      .get('/web-catalog/settings')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(res.body).toMatchObject({
      shippingEnabled: true,
      pickupEnabled: true,
      updatedAt: null,
    });
  });

  it('guarda y devuelve lo guardado', async () => {
    const res = await put(valid).expect(200);
    expect(res.body).toMatchObject(valid);

    const leido = await request(app.getHttpServer())
      .get('/web-catalog/settings')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(leido.body).toMatchObject(valid);
    expect(await prisma.ecommerceSettings.count()).toBe(1);

    // Guardar otra vez actualiza la misma fila.
    await put({ ...valid, shippingFlatRate: null, notificationEmail: '' }).expect(200);
    const fila = await prisma.ecommerceSettings.findUniqueOrThrow({ where: { id: 1 } });
    expect(fila.shippingFlatRate).toBeNull();
    expect(await prisma.auditLog.count({ where: { entity: 'EcommerceSettings' } })).toBe(2);
  });

  it.each([
    ['un monto negativo', { shippingFlatRate: -1 }, 'shippingFlatRate'],
    ['un monto con tres decimales', { freeShippingFrom: 10.005 }, 'freeShippingFrom'],
    ['un email inválido', { notificationEmail: 'pedidos@' }, 'notificationEmail'],
    ['sin retiro ni envío', { pickupEnabled: false, shippingEnabled: false }, 'pickupEnabled'],
    ['sin decir si hay envío', { shippingEnabled: undefined }, 'shippingEnabled'],
    ['un medio de pago (van aparte, F22·2)', { bankTransferEnabled: true }, ''],
  ])('rechaza %s', async (_caso, cambio, campo) => {
    const res = await put({ ...valid, ...cambio }).expect(400);
    if (campo) {
      const issues = (res.body as { details: { issues: Array<{ path: string }> } }).details.issues;
      expect(issues.map((i) => i.path)).toContain(campo);
    }
    expect(await prisma.ecommerceSettings.count()).toBe(0);
  });

  const shippingView = async () =>
    (
      await prisma.$queryRaw<ShippingView[]>`
        SELECT shipping_enabled, shipping_flat_rate_cents, pickup_enabled
        FROM storefront_v1.store_settings`
    )[0];

  it('con el envío apagado el sitio solo ve el retiro, y la tarifa queda guardada (F28·1)', async () => {
    await put(valid).expect(200);
    await prisma.outboxEvent.deleteMany();

    const res = await put({ ...valid, shippingEnabled: false }).expect(200);
    expect(res.body).toMatchObject({ shippingEnabled: false, shippingFlatRate: 4500 });
    expect(await shippingView()).toEqual({
      shipping_enabled: false,
      shipping_flat_rate_cents: 450000,
      pickup_enabled: true,
    });
    // El sitio se entera en el momento, como con cualquier ajuste.
    const [aviso] = await prisma.outboxEvent.findMany({ where: { type: 'catalog.changed' } });
    expect(aviso?.payload).toMatchObject({ scope: 'settings', ids: [] });
  });

  it('prendido y sin tarifa, el envío es a coordinar: alcanza aunque no haya retiro (F28·1)', async () => {
    await put({
      ...valid,
      shippingFlatRate: null,
      freeShippingFrom: null,
      pickupEnabled: false,
    }).expect(200);
    expect(await shippingView()).toEqual({
      shipping_enabled: true,
      shipping_flat_rate_cents: null,
      pickup_enabled: false,
    });
  });

  it.each([
    ['con tarifa y sin retiro', 4500, false, 450000],
    ['sin tarifa, a coordinar', null, true, null],
  ])(
    'la migración deja el envío como estaba en una tienda %s (F28·1)',
    async (_caso, tarifa, retiro, centavos) => {
      // De a una sentencia, como en las demás pruebas de migraciones.
      const statements = readFileSync(MIGRATION, 'utf8')
        .split('\n')
        .filter((line) => !line.trim().startsWith('--'))
        .join('\n')
        .split(';')
        .map((st) => st.trim())
        .filter(Boolean);
      let visto: ShippingView[] = [];
      // Con el dueño del esquema, como `migrate deploy`: la base vuelve a como
      // estaba antes de la migración y, al final, se deshace todo (el DDL de
      // Postgres es transaccional).
      const owner = new PrismaClient({ datasources: { db: { url: TEST_DATABASE_URL } } });
      try {
        await expect(
          owner.$transaction(
            async (tx) => {
              await tx.$executeRawUnsafe('DROP VIEW storefront_v1.store_settings');
              await tx.$executeRawUnsafe(
                'ALTER TABLE "ecommerce_settings" DROP COLUMN "shippingEnabled"',
              );
              await tx.$executeRawUnsafe(
                `INSERT INTO "ecommerce_settings" ("id", "shippingFlatRate", "pickupEnabled", "updatedAt")
                 VALUES (1, $1::numeric, $2, now())`,
                tarifa,
                retiro,
              );
              for (const statement of statements) await tx.$executeRawUnsafe(statement);
              visto = await tx.$queryRaw<ShippingView[]>`
                SELECT shipping_enabled, shipping_flat_rate_cents, pickup_enabled
                FROM storefront_v1.store_settings`;
              throw new Error('se deshace la prueba');
            },
            { timeout: 15_000 },
          ),
        ).rejects.toThrow('se deshace la prueba');
      } finally {
        await owner.$disconnect();
      }

      expect(visto).toEqual([
        { shipping_enabled: true, shipping_flat_rate_cents: centavos, pickup_enabled: retiro },
      ]);
      expect(await shippingView()).toMatchObject({ shipping_enabled: true });
    },
  );

  it('con el efectivo prendido no se puede apagar el retiro (F22·2)', async () => {
    await put(valid).expect(200);
    await prisma.ecommerceSettings.update({ where: { id: 1 }, data: { cashEnabled: true } });
    const res = await put({ ...valid, pickupEnabled: false }).expect(422);
    expect(res.body.details).toMatchObject({ reason: 'CASH_NEEDS_PICKUP' });
  });

  it('sin el permiso ecommerce:settings no se puede leer ni guardar', async () => {
    const sinPermiso = await accessTokenWith(app, ['ecommerce:read', 'ecommerce:write']);
    await put(valid, sinPermiso).expect(403);
    await request(app.getHttpServer())
      .get('/web-catalog/settings')
      .set('Authorization', `Bearer ${sinPermiso}`)
      .expect(403);
  });
});
