import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { CustomerSuspensionReason, CustomerType, PrismaClient } from '@prisma/client';
import * as argon2 from 'argon2';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { HttpExceptionFilter } from '@/common/filters/http-exception.filter';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { PrismaService } from '@/common/prisma/prisma.service';
import { addBusinessMonths, startOfBusinessMonth } from '@/common/utils/date';
import { AuthService } from '@/modules/auth/auth.service';
import { TEST_DATABASE_URL } from '../../../test/db-url';
import { truncateAll } from '../../../test/harness';

const MIGRATION = join(
  __dirname,
  '../../../prisma/migrations/20261220060000_cierre_mensual_a_mano/migration.sql',
);
const PERMISSION = 'customer:monthly-close';
const PATH = '/customers/cron/monthly-close';

type Role = 'admin' | 'operator' | 'viewer' | 'supervisor';
const PASSWORD = 'clave-de-prueba';
const SIN_PERMISO = ['operator', 'viewer', 'supervisor'] as const;

/**
 * F26·6 (D33): el cierre mensual de los compromisos se corre a mano solo con
 * "Correr el cierre mensual", que de entrada tiene solo el admin; hasta acá
 * alcanzaba `customer:write`, que tiene también el operador. Se siembra la base
 * con el seed, se la vuelve a una de antes de F26·6 (sin el permiso), se le
 * aplica la migración y se entra con cada rol por el login real. El rol propio
 * (`supervisor`) tiene `customer:write`: prueba que ese permiso ya no alcanza.
 */
describe('[int] Cierre mensual a mano, con su permiso (F26·6)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const tokens = {} as Record<Role, string>;
  let categoryId: string;
  let seededRoles: string[];

  const runAs = (role: Role) =>
    request(app.getHttpServer()).post(PATH).set('Authorization', `Bearer ${tokens[role]}`);

  const rolesWithPermission = async () =>
    (
      await prisma.rolePermission.findMany({
        where: { permission: { key: PERMISSION } },
        select: { role: { select: { name: true } } },
      })
    )
      .map((rp) => rp.role.name)
      .sort();

  /** Un mayorista con compromiso de 10 unidades por mes en la categoría. */
  const wholesaler = (name: string) =>
    prisma.customer.create({
      data: {
        name,
        type: CustomerType.WHOLESALE,
        categoryCommitments: { create: [{ categoryId, monthlyCommitmentQty: 10 }] },
      },
    });

  /** El mes que cierra el botón, que corre sin `asOf`: el anterior al de hoy. */
  const closedMonth = () => addBusinessMonths(startOfBusinessMonth(new Date()), -1);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    // Igual que main.ts: la autenticación es un guard global.
    app.useGlobalGuards(new JwtAuthGuard(app.get(Reflector)));
    app.useGlobalFilters(new HttpExceptionFilter());
    // Un solo servidor en 127.0.0.1 para toda la suite: si supertest abre un
    // puerto al azar por pedido, en macOS puede caer en uno que otro proceso ya
    // escucha en 127.0.0.1 y el pedido le llega a ese (404).
    await app.listen(0, '127.0.0.1');
    prisma = app.get(PrismaService);

    await truncateAll(prisma);
    execSync('npx tsx prisma/seed.ts', {
      env: {
        ...process.env,
        DATABASE_URL: TEST_DATABASE_URL,
        SEED_ADMIN_EMAIL: 'admin@plastik.local',
        SEED_ADMIN_PASSWORD: PASSWORD,
      },
      stdio: 'pipe',
    });
    seededRoles = await rolesWithPermission();

    // Un rol propio que edita clientes, como el operador.
    const supervisor = await prisma.role.create({ data: { name: 'supervisor', isSystem: false } });
    const customerPerms = await prisma.permission.findMany({
      where: { key: { in: ['customer:read', 'customer:write'] } },
    });
    await prisma.rolePermission.createMany({
      data: customerPerms.map((p) => ({ roleId: supervisor.id, permissionId: p.id })),
    });

    // La migración corre con el dueño del esquema, como `migrate deploy`, sobre
    // una base de antes de F26·6 (sin el permiso), de a una sentencia: Prisma no
    // acepta varias en un mismo pedido.
    const owner = new PrismaClient({ datasources: { db: { url: TEST_DATABASE_URL } } });
    try {
      await owner.$executeRawUnsafe(`DELETE FROM "permissions" WHERE "key" = '${PERMISSION}'`);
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

    ({ id: categoryId } = await prisma.category.create({
      data: { name: 'Cuadernos cierre', slug: 'cuadernos-cierre', baseMarkupPct: 60 },
    }));
  });

  beforeEach(async () => {
    await prisma.monthlyClose.deleteMany();
    await prisma.customerMonthlyVolume.deleteMany();
    await prisma.customerCategoryCommitment.deleteMany();
    await prisma.customer.deleteMany();
  });

  afterAll(async () => {
    await app.close();
  });

  it('el seed se lo da solo al admin', () => {
    expect(seededRoles).toEqual(['admin']);
  });

  it('la migración crea el permiso con su nombre y se lo da solo al admin', async () => {
    const permission = await prisma.permission.findUniqueOrThrow({ where: { key: PERMISSION } });
    expect(permission.description).toMatch(/^Correr el cierre mensual/);
    expect(await rolesWithPermission()).toEqual(['admin']);
  });

  it.each(SIN_PERMISO)('%s recibe 403 y no se suspende a nadie', async (role) => {
    const customer = await wholesaler('Regalería Sur');

    const res = await runAs(role).expect(403);
    expect(res.body.message).toContain(PERMISSION);

    const commitment = await prisma.customerCategoryCommitment.findFirstOrThrow({
      where: { customerId: customer.id },
    });
    expect(commitment.isWholesaleSuspended).toBe(false);
    expect(await prisma.customerMonthlyVolume.count()).toBe(0);
  });

  it('el admin corre el cierre y la respuesta trae evaluados y suspendidos', async () => {
    const missed = await wholesaler('Regalería Sur');
    const fulfilled = await wholesaler('Librería Norte');
    await prisma.customerMonthlyVolume.create({
      data: {
        customerId: fulfilled.id,
        categoryId,
        monthStart: closedMonth(),
        unitsSold: 12,
        committedQty: 10,
      },
    });

    const res = await runAs('admin').expect(201);

    expect(res.body).toMatchObject({
      closedMonth: closedMonth().toISOString(),
      evaluatedCommitments: 2,
      suspendedCommitments: 1,
    });
    const actions = res.body.actions as Array<{ customerName: string; suspended: boolean }>;
    expect(actions.filter((a) => a.suspended).map((a) => a.customerName)).toEqual([
      'Regalería Sur',
    ]);

    const byCustomer = async (customerId: string) =>
      prisma.customerCategoryCommitment.findFirstOrThrow({ where: { customerId } });
    expect(await byCustomer(missed.id)).toMatchObject({
      isWholesaleSuspended: true,
      suspensionReason: CustomerSuspensionReason.MONTHLY_COMMITMENT_MISSED,
    });
    expect((await byCustomer(fulfilled.id)).isWholesaleSuspended).toBe(false);
  });
});
