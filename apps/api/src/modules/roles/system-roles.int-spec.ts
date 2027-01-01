import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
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
  '../../../prisma/migrations/20261218010000_administracion_solo_admin/migration.sql',
);

/** Administración: usuarios, roles, auditoría e integraciones. */
const ADMINISTRACION = ['/users', '/roles', '/roles/permissions', '/audit', '/integrations'];
/** La configuración de llaveros, que lee el cotizador de llaveros. */
const LLAVEROS = ['/keychain-defaults', '/keychain-scale-tiers'];
const PARAMETROS = ['/parameters', '/parameters/machine-hour'];
/** La hora-máquina es todo costo: desde F25·8 pide además "Ver costos y márgenes". */
const HORA_MAQUINA = '/parameters/machine-hour';

type Role = 'admin' | 'operator' | 'viewer';
const PASSWORD = 'clave-de-prueba';

/**
 * F25·1 (D25): quien no es admin ve solo lo que usa de Administración. Se arma
 * una base de antes de F25·1 (el seed más los permisos que el operador y el de
 * solo lectura recibían por terminar en `:read`), se le aplica la migración y
 * se entra con cada rol de sistema por el login real: el token lleva los
 * permisos que quedaron en la base.
 */
describe('[int] Administración por rol de sistema (F25·1)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const tokens = {} as Record<Role, string>;

  const grant = async (roleName: string, keys: string[]) => {
    const role = await prisma.role.findUniqueOrThrow({ where: { name: roleName } });
    const perms = await prisma.permission.findMany({ where: { key: { in: keys } } });
    await prisma.rolePermission.createMany({
      data: perms.map((p) => ({ roleId: role.id, permissionId: p.id })),
      skipDuplicates: true,
    });
  };

  const permissionsOf = async (roleName: string) =>
    (
      await prisma.rolePermission.findMany({
        where: { role: { name: roleName } },
        include: { permission: true },
      })
    ).map((rp) => rp.permission.key);

  /** El status de cada ruta para un rol, como tabla: un fallo muestra todas juntas. */
  const statuses = async (role: Role, paths: string[]) => {
    const out: Record<string, number> = {};
    for (const path of paths) {
      const res = await request(app.getHttpServer())
        .get(path)
        .set('Authorization', `Bearer ${tokens[role]}`);
      out[path] = res.status;
    }
    return out;
  };
  const all = (paths: string[], status: number) =>
    Object.fromEntries(paths.map((path) => [path, status]));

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

    // Una base de antes de F25·1 y un rol propio que el admin armó con lo mismo.
    await grant('operator', ['user:read', 'audit:read']);
    await grant('viewer', ['user:read', 'audit:read', 'parameter:read']);
    await prisma.role.create({ data: { name: 'supervisor', isSystem: false } });
    await grant('supervisor', ['user:read', 'audit:read', 'parameter:read']);

    // La migración corre con el dueño del esquema, como `migrate deploy`.
    const owner = new PrismaClient({ datasources: { db: { url: TEST_DATABASE_URL } } });
    try {
      await owner.$executeRawUnsafe(readFileSync(MIGRATION, 'utf8'));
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
  });

  afterAll(async () => {
    await app.close();
  });

  it('el operador recibe 403 en Administración y 200 en Parámetros y la configuración de llaveros', async () => {
    expect(await statuses('operator', ADMINISTRACION)).toEqual(all(ADMINISTRACION, 403));
    expect(await statuses('operator', [...LLAVEROS, ...PARAMETROS])).toEqual({
      ...all([...LLAVEROS, ...PARAMETROS], 200),
      [HORA_MAQUINA]: 403,
    });
  });

  it('el de solo lectura recibe 403 en Administración, Parámetros y la configuración de llaveros', async () => {
    const paths = [...ADMINISTRACION, ...LLAVEROS, ...PARAMETROS];
    expect(await statuses('viewer', paths)).toEqual(all(paths, 403));
  });

  it('el admin sigue entrando a todo', async () => {
    const paths = [...ADMINISTRACION, ...LLAVEROS, ...PARAMETROS];
    expect(await statuses('admin', paths)).toEqual(all(paths, 200));
  });

  it('la migración no toca al admin ni a un rol armado desde Administración', async () => {
    for (const role of ['admin', 'supervisor']) {
      expect(await permissionsOf(role)).toEqual(
        expect.arrayContaining(['user:read', 'audit:read', 'parameter:read']),
      );
    }
  });
});
