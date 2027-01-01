import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { UnauthorizedException, type INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { PrismaClient } from '@prisma/client';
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
  '../../../prisma/migrations/20261219020000_sin_rol_del_portal/migration.sql',
);
const PASSWORD = 'clave-de-prueba';

/** Los permisos del portal viejo, como los creó la migración `20260508010000_customers`. */
const PORTAL_PERMISSIONS = [
  { id: 'portal_perm_catalog', key: 'portal:catalog:read' },
  { id: 'portal_perm_order', key: 'portal:order:create' },
  { id: 'portal_perm_profile', key: 'portal:profile:edit' },
];

/**
 * F25·5 (D29): un usuario nuevo nace con el rol que se elige, y el rol
 * `customer-portal` del portal viejo deja de existir. Se arma una base de antes
 * de F25·5 (el rol y sus permisos `portal:*`, un rol propio con uno de ellos y
 * usuarios con el rol del portal), se le aplica la migración y se mira qué
 * quedó; después se crean usuarios por la API con el login real del admin.
 */
describe('[int] Usuario nuevo con el rol elegido, sin el rol del portal (F25·5)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let adminToken: string;

  const seed = () =>
    execSync('npx tsx prisma/seed.ts', {
      env: {
        ...process.env,
        DATABASE_URL: TEST_DATABASE_URL,
        SEED_ADMIN_EMAIL: 'admin@plastik.local',
        SEED_ADMIN_PASSWORD: PASSWORD,
      },
      stdio: 'pipe',
    });

  const roleId = async (name: string) =>
    (await prisma.role.findUniqueOrThrow({ where: { name } })).id;

  const userWith = async (email: string, role: string, isActive = true) =>
    prisma.user.create({
      data: {
        email,
        name: email.split('@')[0]!,
        passwordHash: await argon2.hash(PASSWORD),
        roleId: await roleId(role),
        isActive,
      },
    });

  const stored = (email: string) =>
    prisma.user.findUniqueOrThrow({
      where: { email },
      select: { isActive: true, role: { select: { name: true } } },
    });

  const postUser = (body: object) =>
    request(app.getHttpServer())
      .post('/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send(body);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    // Igual que main.ts: la autenticación es un guard global.
    app.useGlobalGuards(new JwtAuthGuard(app.get(Reflector)));
    app.useGlobalFilters(new HttpExceptionFilter());
    await listenForTests(app);
    prisma = app.get(PrismaService);
    auth = app.get(AuthService);

    await truncateAll(prisma);
    seed();

    // Una base de antes de F25·5: el rol del portal con sus tres permisos, un
    // rol armado desde Roles al que le dieron uno, y usuarios con el rol del
    // portal (uno activo, creado por descuido como si fuera del taller, y uno ya
    // desactivado) junto a uno del taller que no se toca.
    await prisma.permission.createMany({
      data: PORTAL_PERMISSIONS.map((p) => ({ ...p, description: p.key })),
    });
    await prisma.role.create({
      data: {
        id: 'role_customer_portal',
        name: 'customer-portal',
        description:
          'Cuenta de portal de un cliente. Acceso limitado a catálogo y pedidos propios.',
        isSystem: true,
        permissions: {
          create: PORTAL_PERMISSIONS.map((p) => ({ permissionId: p.id })),
        },
      },
    });
    const customerRead = await prisma.permission.findUniqueOrThrow({
      where: { key: 'customer:read' },
    });
    await prisma.role.create({
      data: {
        name: 'supervisor',
        isSystem: false,
        permissions: {
          create: [{ permissionId: customerRead.id }, { permissionId: 'portal_perm_catalog' }],
        },
      },
    });
    await userWith('cliente@plastik.local', 'customer-portal');
    await userWith('cliente-viejo@plastik.local', 'customer-portal', false);
    await userWith('operator@plastik.local', 'operator');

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

    adminToken = (await auth.login('admin@plastik.local', PASSWORD)).accessToken;
  });

  afterAll(async () => {
    await app.close();
  });

  describe('la migración', () => {
    it('borra el rol del portal y los permisos portal:*, también de un rol propio', async () => {
      expect(await prisma.role.findUnique({ where: { name: 'customer-portal' } })).toBeNull();
      expect(await prisma.permission.count({ where: { key: { startsWith: 'portal:' } } })).toBe(0);

      const supervisor = await prisma.rolePermission.findMany({
        where: { role: { name: 'supervisor' } },
        include: { permission: true },
      });
      expect(supervisor.map((rp) => rp.permission.key)).toEqual(['customer:read']);

      // "Habilitar el catálogo en la tienda" (F25·4) no es de los `portal:*`.
      const storeCatalog = await prisma.permission.findUniqueOrThrow({
        where: { key: 'customer:portal:manage' },
        include: { roles: { include: { role: true } } },
      });
      expect(storeCatalog.roles.map((rp) => rp.role.name)).toEqual(['admin']);
    });

    it('desactiva a quien tenía el rol del portal y lo pasa a solo lectura', async () => {
      expect(await stored('cliente@plastik.local')).toEqual({
        isActive: false,
        role: { name: 'viewer' },
      });
      expect(await stored('cliente-viejo@plastik.local')).toEqual({
        isActive: false,
        role: { name: 'viewer' },
      });
      await expect(auth.login('cliente@plastik.local', PASSWORD)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('no toca a los usuarios del taller', async () => {
      expect(await stored('operator@plastik.local')).toEqual({
        isActive: true,
        role: { name: 'operator' },
      });
      expect(await stored('admin@plastik.local')).toEqual({
        isActive: true,
        role: { name: 'admin' },
      });
    });

    it('el rol ya no se ofrece, y el seed no vuelve a crear sus permisos', async () => {
      const roles = await request(app.getHttpServer())
        .get('/roles')
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
      expect(roles.body.map((r: { name: string }) => r.name)).toEqual([
        'admin',
        'operator',
        'supervisor',
        'viewer',
      ]);

      seed();

      expect(await prisma.role.findUnique({ where: { name: 'customer-portal' } })).toBeNull();
      expect(await prisma.permission.count({ where: { key: { startsWith: 'portal:' } } })).toBe(0);
    });
  });

  describe('crear un usuario', () => {
    const nuevo = { email: 'nuevo@plastik.local', name: 'Nuevo', password: PASSWORD };

    it('sin rol, da 400 y no lo crea', async () => {
      const res = await postUser(nuevo).expect(400);
      const issues = (res.body as { details: { issues: Array<{ path: string }> } }).details.issues;
      expect(issues.map((i) => i.path)).toEqual(['roleId']);
      await postUser({ ...nuevo, roleId: '' }).expect(400);
      await postUser({ ...nuevo, roleId: 'role_customer_portal' }).expect(404);

      expect(await prisma.user.count({ where: { email: nuevo.email } })).toBe(0);
    });

    it('con el rol elegido, nace con ese rol', async () => {
      const res = await postUser({ ...nuevo, roleId: await roleId('operator') }).expect(201);
      expect(res.body).toMatchObject({
        email: nuevo.email,
        isActive: true,
        role: { name: 'operator' },
      });
      expect(await stored(nuevo.email)).toEqual({ isActive: true, role: { name: 'operator' } });
    });
  });
});
