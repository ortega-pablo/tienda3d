import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { CustomerType, PrismaClient } from '@prisma/client';
import * as argon2 from 'argon2';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { HttpExceptionFilter } from '@/common/filters/http-exception.filter';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { PrismaService } from '@/common/prisma/prisma.service';
import { AuthService } from '@/modules/auth/auth.service';
import { TEST_DATABASE_URL } from '../../../test/db-url';
import { listenForTests, truncateAll } from '../../../test/harness';

const MIGRATION = join(
  __dirname,
  '../../../prisma/migrations/20261219010000_catalogo_en_la_tienda/migration.sql',
);
const PERMISSION = 'customer:portal:manage';

type Role = 'admin' | 'operator' | 'supervisor';
const PASSWORD = 'clave-de-prueba';

/**
 * F25·4 (D28): abrirle o cerrarle a un cliente su catálogo en la tienda (la
 * casilla "Catálogo en la tienda", `hasPortalAccess`) pide "Habilitar el
 * catálogo en la tienda", el `customer:portal:manage` del portal viejo. Se arma
 * una base de antes de F25·4 (el permiso con su nombre viejo, en el admin y, por
 * las dudas, en el operador y en un rol propio), se le aplica la migración y se
 * entra con cada rol por el login real.
 */
describe('[int] Catálogo en la tienda por rol (F25·4)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const tokens = {} as Record<Role, string>;

  const as = (role: Role) => ({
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

  /** Un mayorista, con o sin catálogo en la tienda. */
  const wholesaler = (name: string, hasPortalAccess: boolean) =>
    prisma.customer.create({
      data: {
        name,
        type: CustomerType.WHOLESALE,
        email: `${name.toLowerCase().replace(/\W+/g, '-')}@example.com`,
        hasPortalAccess,
      },
    });

  const stored = (id: string) =>
    prisma.customer.findUniqueOrThrow({
      where: { id },
      select: { name: true, phone: true, hasPortalAccess: true },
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
    execSync('npx tsx prisma/seed.ts', {
      env: {
        ...process.env,
        DATABASE_URL: TEST_DATABASE_URL,
        SEED_ADMIN_EMAIL: 'admin@plastik.local',
        SEED_ADMIN_PASSWORD: PASSWORD,
      },
      stdio: 'pipe',
    });

    // Una base de antes de F25·4: el permiso del portal viejo, con su nombre de
    // entonces, en el admin. El operador no lo recibía, pero un admin pudo
    // dárselo cuando no controlaba nada; un rol propio con permiso para editar
    // clientes lo conserva.
    await prisma.permission.update({
      where: { key: PERMISSION },
      data: { description: 'Gestionar cuentas de portal de los clientes' },
    });
    await grant('operator', [PERMISSION]);
    await prisma.role.create({ data: { name: 'supervisor', isSystem: false } });
    await grant('supervisor', ['customer:read', 'customer:write', PERMISSION]);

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
    for (const role of ['operator', 'supervisor'] as const) {
      const { id: roleId } = await prisma.role.findUniqueOrThrow({ where: { name: role } });
      await prisma.user.create({
        data: { email: `${role}@plastik.local`, name: role, passwordHash, roleId },
      });
    }
    const auth = app.get(AuthService);
    for (const role of ['admin', 'operator', 'supervisor'] as const) {
      tokens[role] = (await auth.login(`${role}@plastik.local`, PASSWORD)).accessToken;
    }
  });

  afterAll(async () => {
    await app.close();
  });

  it('la migración le da su nombre al permiso, lo deja en el admin y se lo saca al operador', async () => {
    const permission = await prisma.permission.findUniqueOrThrow({
      where: { key: PERMISSION },
      include: { roles: { include: { role: true } } },
    });
    expect(permission.description).toMatch(/^Habilitar el catálogo en la tienda/);
    expect(permission.roles.map((rp) => rp.role.name).sort()).toEqual(['admin', 'supervisor']);
  });

  describe('el operador', () => {
    it('edita un cliente sin tocar la casilla, aunque mande el valor que ya tiene', async () => {
      const closed = await wholesaler('Regalería Sur', false);
      const open = await wholesaler('Librería Norte', true);

      await as('operator')
        .patch(`/customers/${closed.id}`, { name: 'Regalería Sur SRL', phone: '261 555 0101' })
        .expect(200);
      // La ficha manda todos sus campos al guardar, la casilla incluida.
      await as('operator')
        .patch(`/customers/${open.id}`, { name: 'Librería Norte SA', hasPortalAccess: true })
        .expect(200);

      expect(await stored(closed.id)).toEqual({
        name: 'Regalería Sur SRL',
        phone: '261 555 0101',
        hasPortalAccess: false,
      });
      expect(await stored(open.id)).toMatchObject({
        name: 'Librería Norte SA',
        hasPortalAccess: true,
      });
    });

    it('recibe 403 si abre o cierra el catálogo de un cliente, y no se guarda nada', async () => {
      const closed = await wholesaler('Bazar Oeste', false);
      const open = await wholesaler('Kiosco Este', true);

      const res = await as('operator')
        .patch(`/customers/${closed.id}`, { name: 'Bazar Oeste SRL', hasPortalAccess: true })
        .expect(403);
      expect(res.body.message).toContain(PERMISSION);
      await as('operator').patch(`/customers/${open.id}`, { hasPortalAccess: false }).expect(403);

      expect(await stored(closed.id)).toMatchObject({
        name: 'Bazar Oeste',
        hasPortalAccess: false,
      });
      expect((await stored(open.id)).hasPortalAccess).toBe(true);
    });

    it('crea un cliente sin catálogo, pero recibe 403 si lo crea con la casilla', async () => {
      await as('operator')
        .post('/customers', { name: 'Papelera Centro', hasPortalAccess: true })
        .expect(403);
      expect(await prisma.customer.count({ where: { name: 'Papelera Centro' } })).toBe(0);

      const res = await as('operator')
        .post('/customers', { name: 'Papelera Centro', hasPortalAccess: false })
        .expect(201);
      expect(res.body.hasPortalAccess).toBe(false);
      await as('operator').post('/customers', { name: 'Imprenta Sur' }).expect(201);
    });
  });

  describe('quien tiene el permiso', () => {
    it('el admin abre y cierra el catálogo de un cliente', async () => {
      const closed = await wholesaler('Regalos Andes', false);
      const open = await wholesaler('Cotillón Cuyo', true);

      const opened = await as('admin')
        .patch(`/customers/${closed.id}`, { hasPortalAccess: true })
        .expect(200);
      expect(opened.body.hasPortalAccess).toBe(true);
      await as('admin').patch(`/customers/${open.id}`, { hasPortalAccess: false }).expect(200);

      expect((await stored(closed.id)).hasPortalAccess).toBe(true);
      expect((await stored(open.id)).hasPortalAccess).toBe(false);
    });

    it('el admin crea un cliente con el catálogo abierto', async () => {
      const res = await as('admin')
        .post('/customers', { name: 'Mayorista Maipú', hasPortalAccess: true })
        .expect(201);
      expect(res.body.hasPortalAccess).toBe(true);
    });

    it('un rol armado desde Roles con el permiso también lo cambia', async () => {
      const closed = await wholesaler('Juguetería Luján', false);
      await as('supervisor')
        .patch(`/customers/${closed.id}`, { hasPortalAccess: true })
        .expect(200);
      expect((await stored(closed.id)).hasPortalAccess).toBe(true);
    });
  });
});
