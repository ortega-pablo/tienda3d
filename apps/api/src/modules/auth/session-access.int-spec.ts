import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import * as argon2 from 'argon2';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { HttpExceptionFilter } from '@/common/filters/http-exception.filter';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { PrismaService } from '@/common/prisma/prisma.service';
import { listenForTests, truncateAll } from '../../../test/harness';
import { REFRESH_COOKIE } from './auth.cookies';
import { AuthService } from './auth.service';

const PASSWORD = 'clave-de-prueba';
const PERMISSIONS = ['customer:read', 'customer:write', 'user:read', 'user:manage', 'role:manage'];

interface Staff {
  id: string;
  email: string;
  roleId: string;
  token: string;
  refreshToken: string;
}

/**
 * F25·6 (D30): la API lee en cada pedido si el usuario está activo y qué
 * permisos tiene su rol, en lugar de confiar en los que traía el token. Cada
 * caso hace primero un pedido que sale bien, para que la API ya tenga al
 * usuario leído, y después prueba que el cambio vale en el pedido siguiente,
 * con el mismo token y sin esperar a que venza. Se entra por el login real.
 */
describe('[int] Un cambio de permisos o una desactivación se aplican al instante (F25·6)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let admin: string;
  let viewerRoleId: string;

  const http = () => request(app.getHttpServer());
  const as = (token: string) => ({
    get: (path: string) => http().get(path).set('Authorization', `Bearer ${token}`),
    post: (path: string, body: object) =>
      http().post(path).set('Authorization', `Bearer ${token}`).send(body),
    patch: (path: string, body: object) =>
      http().patch(path).set('Authorization', `Bearer ${token}`).send(body),
    put: (path: string, body: object) =>
      http().put(path).set('Authorization', `Bearer ${token}`).send(body),
  });
  const refresh = (refreshToken: string) =>
    http().post('/auth/refresh').set('Cookie', `${REFRESH_COOKIE}=${refreshToken}`);

  /** Un rol con esos permisos. */
  const role = async (name: string, keys: string[]) => {
    const permissions = await prisma.permission.findMany({ where: { key: { in: keys } } });
    return prisma.role.create({
      data: { name, permissions: { create: permissions.map((p) => ({ permissionId: p.id })) } },
    });
  };

  /** Una persona del taller con su propio rol, que ya entró. */
  const staff = async (name: string, keys: string[]): Promise<Staff> => {
    const { id: roleId } = await role(`rol-${name}`, keys);
    const email = `${name}@plastik.local`;
    const { id } = await prisma.user.create({
      data: { email, name, passwordHash: await argon2.hash(PASSWORD), roleId },
    });
    const session = await auth.login(email, PASSWORD);
    return { id, email, roleId, token: session.accessToken, refreshToken: session.refreshToken };
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    // Igual que main.ts: las cookies, la autenticación como guard global y el filtro.
    app.use(cookieParser());
    app.useGlobalGuards(new JwtAuthGuard(app.get(Reflector)));
    app.useGlobalFilters(new HttpExceptionFilter());
    await listenForTests(app);
    prisma = app.get(PrismaService);
    auth = app.get(AuthService);

    await truncateAll(prisma);
    await prisma.permission.createMany({ data: PERMISSIONS.map((key) => ({ key })) });
    viewerRoleId = (await role('viewer', ['customer:read'])).id;
    admin = (await staff('admin', PERMISSIONS)).token;
  });

  afterAll(async () => {
    await app.close();
  });

  describe('una desactivación', () => {
    it('da 401 en el pedido siguiente, aunque el token no haya vencido', async () => {
      const ana = await staff('ana', ['customer:read']);
      await as(ana.token).get('/customers').expect(200);

      await as(admin).patch(`/users/${ana.id}`, { isActive: false }).expect(200);

      await as(ana.token).get('/customers').expect(401);
      // Lo que usa el panel para saber quién es: con 401 lo manda al ingreso.
      await as(ana.token).get('/auth/me').expect(401);
    });

    it('no deja renovar la sesión, ni aunque lo vuelvan a activar', async () => {
      const beto = await staff('beto', ['customer:read']);
      // Activo, renueva: la cookie nueva reemplaza a la del ingreso.
      const renewed = await refresh(beto.refreshToken).expect(200);
      const cookie = ([] as string[])
        .concat(renewed.headers['set-cookie'] ?? [])
        .find((c) => c.startsWith(`${REFRESH_COOKIE}=`));
      const current = cookie!.split(';')[0]!.slice(REFRESH_COOKIE.length + 1);

      await as(admin).patch(`/users/${beto.id}`, { isActive: false }).expect(200);
      await refresh(current).expect(401);

      // Desactivar cerró sus sesiones: activado de nuevo, tiene que volver a ingresar.
      await as(admin).patch(`/users/${beto.id}`, { isActive: true }).expect(200);
      await refresh(current).expect(401);
      const again = await auth.login(beto.email, PASSWORD);
      await as(again.accessToken).get('/customers').expect(200);
    });
  });

  describe('un cambio de permisos', () => {
    it('sacarle un permiso a un rol da 403 en el pedido siguiente', async () => {
      const carla = await staff('carla', ['customer:read', 'customer:write']);
      await as(carla.token).get('/customers').expect(200);

      await as(admin)
        .put(`/roles/${carla.roleId}/permissions`, { permissions: ['customer:write'] })
        .expect(200);

      const res = await as(carla.token).get('/customers').expect(403);
      expect(res.body.message).toContain('customer:read');
      // El panel arma el menú con esto: ya no lo trae.
      const me = await as(carla.token).get('/auth/me').expect(200);
      expect(me.body.permissions).toEqual(['customer:write']);
    });

    it('devolvérselo también vale en el pedido siguiente', async () => {
      const dario = await staff('dario', ['customer:write']);
      await as(dario.token).get('/customers').expect(403);

      await as(admin)
        .put(`/roles/${dario.roleId}/permissions`, {
          permissions: ['customer:read', 'customer:write'],
        })
        .expect(200);

      await as(dario.token).get('/customers').expect(200);
    });

    it('pasar a alguien a otro rol vale en el pedido siguiente', async () => {
      const eva = await staff('eva', ['customer:read', 'customer:write']);
      await as(eva.token).post('/customers', { name: 'Bazar Sur' }).expect(201);

      await as(admin).patch(`/users/${eva.id}`, { roleId: viewerRoleId }).expect(200);

      await as(eva.token).post('/customers', { name: 'Bazar Norte' }).expect(403);
      await as(eva.token).get('/customers').expect(200);
      expect(await prisma.customer.count({ where: { name: 'Bazar Norte' } })).toBe(0);
    });
  });

  it('el token solo dice quién es: los permisos que traiga no cuentan', async () => {
    const fede = await staff('fede', ['customer:read']);
    // `ver` es la versión de la sesión, que sube al cambiar la contraseña (F26·1).
    expect(Object.keys(app.get(JwtService).decode(fede.token)).sort()).toEqual([
      'exp',
      'iat',
      'sub',
      'ver',
    ]);

    // Un token de antes, con los permisos adentro, vale solo por los de su rol.
    const old = app.get(JwtService).sign({
      sub: fede.id,
      email: fede.email,
      role: 'admin',
      permissions: PERMISSIONS,
    });
    await as(old).get('/customers').expect(200);
    await as(old).post('/customers', { name: 'Kiosco Este' }).expect(403);
    await as(old).get('/users').expect(403);
  });
});
