import { execSync } from 'node:child_process';
import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import * as argon2 from 'argon2';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { HttpExceptionFilter } from '@/common/filters/http-exception.filter';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { PrismaService } from '@/common/prisma/prisma.service';
import { AuthService } from '@/modules/auth/auth.service';
import { TEST_DATABASE_URL } from '../../../test/db-url';
import { truncateAll } from '../../../test/harness';

const PASSWORD = 'clave-de-prueba';
const SYSTEM_ROLES = ['admin', 'operator', 'viewer'] as const;

interface RoleDto {
  id: string;
  name: string;
  isSystem: boolean;
  permissions: string[];
  userCount: number;
}

/**
 * F26·4 (D32): lo que usa la pantalla de Roles y permisos para renombrar y
 * borrar un rol. Los roles del sistema salen del seed, y se entra por el login
 * real: el admin con `role:manage` y el operador sin él.
 */
describe('[int] Renombrar y borrar roles (F26·4)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let admin: string;
  let operator: string;
  let viewerRoleId: string;

  const as = (token: string) => {
    const auth = (r: request.Test) => r.set('Authorization', `Bearer ${token}`);
    const server = () => request(app.getHttpServer());
    return {
      get: (path: string) => auth(server().get(path)),
      post: (path: string, body: object) => auth(server().post(path)).send(body),
      patch: (path: string, body: object) => auth(server().patch(path)).send(body),
      put: (path: string, body: object) => auth(server().put(path)).send(body),
      delete: (path: string) => auth(server().delete(path)),
    };
  };

  /** Lo que lista la pantalla. */
  const listed = async (): Promise<RoleDto[]> =>
    (await as(admin).get('/roles').expect(200)).body as RoleDto[];

  const createRole = async (name: string): Promise<RoleDto> =>
    (await as(admin).post('/roles', { name }).expect(201)).body as RoleDto;

  const userWith = (roleId: string, name: string, isActive = true) =>
    prisma.user.create({
      data: { email: `${name}@plastik.local`, name, passwordHash: 'x', roleId, isActive },
    });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    // Igual que main.ts: la autenticación es un guard global.
    app.useGlobalGuards(new JwtAuthGuard(app.get(Reflector)));
    app.useGlobalFilters(new HttpExceptionFilter());
    // Un solo servidor en 127.0.0.1 para toda la suite: si supertest abre un
    // puerto al azar por pedido, en macOS puede caer en uno que otro proceso ya
    // escucha y el pedido le llega a ese (404).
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

    const { id: operatorRoleId } = await prisma.role.findUniqueOrThrow({
      where: { name: 'operator' },
    });
    await prisma.user.create({
      data: {
        email: 'operator@plastik.local',
        name: 'operator',
        passwordHash: await argon2.hash(PASSWORD),
        roleId: operatorRoleId,
      },
    });
    ({ id: viewerRoleId } = await prisma.role.findUniqueOrThrow({ where: { name: 'viewer' } }));

    const auth = app.get(AuthService);
    admin = (await auth.login('admin@plastik.local', PASSWORD)).accessToken;
    operator = (await auth.login('operator@plastik.local', PASSWORD)).accessToken;
  });

  afterAll(async () => {
    await app.close();
  });

  it('un rol creado a mano se renombra y se borra, con sus permisos', async () => {
    const created = await createRole('ventas');
    expect(created).toMatchObject({ name: 'ventas', isSystem: false, userCount: 0 });
    await as(admin)
      .put(`/roles/${created.id}/permissions`, { permissions: ['quote:read', 'customer:read'] })
      .expect(200);

    // Sin los espacios de los costados, y con sus permisos intactos.
    const renamed = await as(admin)
      .patch(`/roles/${created.id}`, { name: '  mostrador  ' })
      .expect(200);
    expect(renamed.body).toMatchObject({ id: created.id, name: 'mostrador' });
    expect((renamed.body as RoleDto).permissions.sort()).toEqual(['customer:read', 'quote:read']);
    const names = (await listed()).map((r) => r.name);
    expect(names).toContain('mostrador');
    expect(names).not.toContain('ventas');

    await as(admin).delete(`/roles/${created.id}`).expect(204);
    expect((await listed()).map((r) => r.id)).not.toContain(created.id);
    expect(await prisma.role.findUnique({ where: { id: created.id } })).toBeNull();
    expect(await prisma.rolePermission.count({ where: { roleId: created.id } })).toBe(0);
  });

  it('no se renombra a un nombre que ya existe ni a uno vacío', async () => {
    const role = await createRole('deposito');

    const taken = await as(admin).patch(`/roles/${role.id}`, { name: 'operator' }).expect(400);
    expect(taken.body.message).toBe('Ya existe un rol con ese nombre');

    const blank = await as(admin).patch(`/roles/${role.id}`, { name: '   ' }).expect(400);
    expect(blank.body.details.issues).toEqual([
      { path: 'name', message: 'Poné un nombre para el rol' },
    ]);

    // Guardar el mismo nombre no cuenta como repetido.
    await as(admin).patch(`/roles/${role.id}`, { name: 'deposito' }).expect(200);
    expect((await prisma.role.findUniqueOrThrow({ where: { id: role.id } })).name).toBe('deposito');
  });

  it('los roles del sistema no se renombran ni se borran, y la API dice por qué', async () => {
    const roles = await listed();
    for (const name of SYSTEM_ROLES) {
      const role = roles.find((r) => r.name === name)!;
      expect(role.isSystem).toBe(true);

      const rename = await as(admin)
        .patch(`/roles/${role.id}`, { name: `${name}-2` })
        .expect(400);
      expect(rename.body.message).toBe(
        `"${name}" es un rol del sistema y no se renombra: el sistema lo reconoce por su nombre.`,
      );

      const remove = await as(admin).delete(`/roles/${role.id}`).expect(400);
      expect(remove.body.message).toBe(`"${name}" es un rol del sistema y no se borra.`);
    }
    // Siguen los tres, con su nombre.
    expect(
      await prisma.role.count({ where: { name: { in: [...SYSTEM_ROLES] }, isSystem: true } }),
    ).toBe(3);
  });

  it('un rol con usuarios no se borra, aunque estén desactivados, y la API dice cuántos lo tienen', async () => {
    const role = await createRole('taller');
    const ana = await userWith(role.id, 'ana');
    const beto = await userWith(role.id, 'beto', false);

    // La pantalla deshabilita "Borrar" con lo que cuenta la lista.
    expect((await listed()).find((r) => r.id === role.id)?.userCount).toBe(2);
    const two = await as(admin).delete(`/roles/${role.id}`).expect(400);
    expect(two.body.message).toBe(
      '"taller" lo tienen 2 usuarios: pasalos a otro rol en Usuarios y después borralo.',
    );

    await as(admin).patch(`/users/${ana.id}`, { roleId: viewerRoleId }).expect(200);
    const one = await as(admin).delete(`/roles/${role.id}`).expect(400);
    expect(one.body.message).toBe(
      '"taller" lo tiene 1 usuario: pasalo a otro rol en Usuarios y después borralo.',
    );
    expect(await prisma.role.findUnique({ where: { id: role.id } })).not.toBeNull();

    await as(admin).patch(`/users/${beto.id}`, { roleId: viewerRoleId }).expect(200);
    await as(admin).delete(`/roles/${role.id}`).expect(204);
  });

  it('sin role:manage no se renombra ni se borra', async () => {
    const role = await createRole('compras');

    await as(operator).patch(`/roles/${role.id}`, { name: 'compras-2' }).expect(403);
    await as(operator).delete(`/roles/${role.id}`).expect(403);
    expect((await prisma.role.findUniqueOrThrow({ where: { id: role.id } })).name).toBe('compras');
  });
});
