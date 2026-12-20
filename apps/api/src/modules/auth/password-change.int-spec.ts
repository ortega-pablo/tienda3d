import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { PASSWORD_CHANGE_REQUIRED } from '@tienda3d/shared';
import * as argon2 from 'argon2';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { HttpExceptionFilter } from '@/common/filters/http-exception.filter';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { PrismaService } from '@/common/prisma/prisma.service';
import { collectRoutes } from '@/common/security/route-permissions';
import { truncateAll } from '../../../test/harness';
import { ACCESS_COOKIE, REFRESH_COOKIE } from './auth.cookies';
import { AuthService } from './auth.service';

const PASSWORD = 'clave-de-prueba';
const NEW_PASSWORD = 'una frase bastante larga';
const TEMPORARY = 'temporal-del-admin-7';
const PERMISSIONS = ['customer:read', 'customer:write', 'user:read', 'user:manage', 'role:manage'];

/** Las rutas que se pueden usar con una contraseña temporal, además de las públicas. */
const ALLOWED_WITH_TEMPORARY = new Set(['AuthController.me', 'AuthController.changeOwnPassword']);

interface Staff {
  id: string;
  email: string;
  token: string;
  refreshToken: string;
}

/**
 * F26·1 (D31): cada usuario cambia su contraseña con la actual, y el admin le
 * pone una temporal que obliga a cambiarla. Cambiarla cierra las otras
 * sesiones al instante. Se entra por el login real; las sesiones de cada caso
 * salen del servicio, para no gastar el límite de 10 por minuto del login.
 */
describe('[int] Cambiar la contraseña y la contraseña temporal (F26·1)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let admin: Staff;

  const http = () => request(app.getHttpServer());
  const as = (token: string) => ({
    get: (path: string) => http().get(path).set('Authorization', `Bearer ${token}`),
    post: (path: string, body: object = {}) =>
      http().post(path).set('Authorization', `Bearer ${token}`).send(body),
    patch: (path: string, body: object) =>
      http().patch(path).set('Authorization', `Bearer ${token}`).send(body),
  });
  const changeOwn = (token: string, currentPassword: string, newPassword: string) =>
    as(token).patch('/auth/me/password', { currentPassword, newPassword });
  const setTemporary = (userId: string, password: string) =>
    as(admin.token).patch(`/users/${userId}/password`, { password });
  const refresh = (refreshToken: string) =>
    http().post('/auth/refresh').set('Cookie', `${REFRESH_COOKIE}=${refreshToken}`);
  /** El valor de una cookie que puso la respuesta. */
  const cookie = (res: request.Response, name: string): string => {
    const found = ([] as string[])
      .concat(res.headers['set-cookie'] ?? [])
      .find((c) => c.startsWith(`${name}=`));
    if (!found) throw new Error(`La respuesta no puso ${name}`);
    return found.split(';')[0]!.slice(name.length + 1);
  };

  /** Una persona del taller con su propio rol, que ya entró. */
  const staff = async (name: string, keys: string[]): Promise<Staff> => {
    const permissions = await prisma.permission.findMany({ where: { key: { in: keys } } });
    const { id: roleId } = await prisma.role.create({
      data: {
        name: `rol-${name}`,
        permissions: { create: permissions.map((p) => ({ permissionId: p.id })) },
      },
    });
    const email = `${name}@plastik.local`;
    const { id } = await prisma.user.create({
      data: { email, name, passwordHash: await argon2.hash(PASSWORD), roleId },
    });
    return { id, email, ...(await session(email, PASSWORD)) };
  };
  const session = async (email: string, password: string) => {
    const { accessToken, refreshToken } = await auth.login(email, password);
    return { token: accessToken, refreshToken };
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    // Igual que main.ts: las cookies, la autenticación como guard global y el filtro.
    app.use(cookieParser());
    app.useGlobalGuards(new JwtAuthGuard(app.get(Reflector)));
    app.useGlobalFilters(new HttpExceptionFilter());
    // Un solo servidor en 127.0.0.1 para toda la suite: si supertest abre un
    // puerto al azar por pedido, en macOS puede caer en uno que otro proceso
    // ya escucha en 127.0.0.1 y el pedido le llega a ese (404).
    await app.listen(0, '127.0.0.1');
    prisma = app.get(PrismaService);
    auth = app.get(AuthService);

    await truncateAll(prisma);
    await prisma.permission.createMany({ data: PERMISSIONS.map((key) => ({ key })) });
    admin = await staff('admin', PERMISSIONS);
  });

  afterAll(async () => {
    await app.close();
  });

  describe('el cambio propio', () => {
    it('pide la actual: con una equivocada falla y la contraseña sigue igual', async () => {
      const ana = await staff('ana', ['customer:read']);

      const wrong = await changeOwn(ana.token, 'no-es-la-mia', NEW_PASSWORD).expect(400);
      expect(wrong.body.message).toBe('La contraseña actual no es correcta');
      await expect(auth.login(ana.email, NEW_PASSWORD)).rejects.toThrow('Credenciales inválidas');
      await as(ana.token).get('/customers').expect(200);

      const ok = await changeOwn(ana.token, PASSWORD, NEW_PASSWORD).expect(200);
      expect(ok.body.user).toMatchObject({ email: ana.email, mustChangePassword: false });
      await expect(auth.login(ana.email, PASSWORD)).rejects.toThrow('Credenciales inválidas');
      await expect(auth.login(ana.email, NEW_PASSWORD)).resolves.toBeDefined();
    });

    it('cierra las otras sesiones al instante; la de donde se cambia sigue', async () => {
      const beto = await staff('beto', ['customer:read']);
      const other = await session(beto.email, PASSWORD);
      await as(other.token).get('/customers').expect(200);

      const res = await changeOwn(beto.token, PASSWORD, NEW_PASSWORD).expect(200);

      // La otra sesión: el token de acceso, sin vencer, ya no vale, ni su refresh.
      await as(other.token).get('/customers').expect(401);
      await as(other.token).get('/auth/me').expect(401);
      await refresh(other.refreshToken).expect(401);
      // La de donde se cambió sigue con las cookies nuevas, no con las de antes.
      await as(beto.token).get('/customers').expect(401);
      await refresh(beto.refreshToken).expect(401);
      await as(cookie(res, ACCESS_COOKIE)).get('/customers').expect(200);
      await refresh(cookie(res, REFRESH_COOKIE)).expect(200);
    });

    it('la nueva tiene al menos 12 caracteres, no es la actual ni el email', async () => {
      const carla = await staff('carla', ['customer:read']);

      const short = await changeOwn(carla.token, PASSWORD, 'corta-de-11').expect(400);
      expect(JSON.stringify(short.body.details)).toContain('al menos 12 caracteres');
      const same = await changeOwn(carla.token, PASSWORD, PASSWORD).expect(400);
      expect(same.body.message).toBe('La contraseña nueva tiene que ser distinta de la actual');
      const email = await changeOwn(carla.token, PASSWORD, carla.email.toUpperCase()).expect(400);
      expect(email.body.message).toBe('La contraseña no puede ser el email');

      // Ninguno la cambió ni cerró la sesión.
      await as(carla.token).get('/customers').expect(200);
      await expect(auth.login(carla.email, PASSWORD)).resolves.toBeDefined();
    });

    it('no pide user:manage, que sigue haciendo falta para la de otro', async () => {
      const dario = await staff('dario', ['customer:read']);

      await as(dario.token)
        .patch(`/users/${admin.id}/password`, { password: TEMPORARY })
        .expect(403);
      await changeOwn(dario.token, PASSWORD, NEW_PASSWORD).expect(200);
      await expect(auth.login(admin.email, PASSWORD)).resolves.toBeDefined();
    });

    it('una actual equivocada suma intentos, como el login, y bloquea la cuenta', async () => {
      // Por el servicio: por HTTP, el límite de 10 por minuto cortaría antes.
      const eva = await staff('eva', ['customer:read']);
      for (let i = 0; i < 8; i++) {
        await expect(auth.changeOwnPassword(eva.id, 'no-es-la-mia', NEW_PASSWORD)).rejects.toThrow(
          'La contraseña actual no es correcta',
        );
      }

      await expect(auth.login(eva.email, PASSWORD)).rejects.toThrow('Credenciales inválidas');
      await expect(auth.changeOwnPassword(eva.id, PASSWORD, NEW_PASSWORD)).rejects.toThrow(
        /demasiados intentos/,
      );
    });
  });

  describe('la contraseña temporal', () => {
    it('la pone el admin, cierra las sesiones y obliga a cambiarla al entrar', async () => {
      const fede = await staff('fede', ['customer:read', 'customer:write']);
      await as(fede.token).get('/customers').expect(200);

      await setTemporary(fede.id, TEMPORARY).expect(200);

      // Sus sesiones se cerraron al instante.
      await as(fede.token).get('/customers').expect(401);
      await refresh(fede.refreshToken).expect(401);
      await expect(auth.login(fede.email, PASSWORD)).rejects.toThrow('Credenciales inválidas');

      // Entra con la temporal, por el login real, y el panel sabe que tiene que cambiarla.
      const login = await http()
        .post('/auth/login')
        .send({ email: fede.email, password: TEMPORARY })
        .expect(200);
      expect(login.body.user.mustChangePassword).toBe(true);
      const token = cookie(login, ACCESS_COOKIE);
      const me = await as(token).get('/auth/me').expect(200);
      expect(me.body).toMatchObject({ email: fede.email, mustChangePassword: true });

      // Tiene el permiso, pero con la temporal no puede usarlo.
      const blocked = await as(token).get('/customers').expect(403);
      expect(blocked.body.details.reason).toBe(PASSWORD_CHANGE_REQUIRED);
      await as(token).post('/customers', { name: 'Bazar Sur' }).expect(403);
      expect(await prisma.customer.count({ where: { name: 'Bazar Sur' } })).toBe(0);

      // Renovar la sesión no la libera.
      const renewed = await refresh(cookie(login, REFRESH_COOKIE)).expect(200);
      await as(cookie(renewed, ACCESS_COOKIE)).get('/customers').expect(403);

      // La temporal no sirve como nueva: hay que elegir otra.
      await changeOwn(cookie(renewed, ACCESS_COOKIE), TEMPORARY, TEMPORARY).expect(400);
      const changed = await changeOwn(
        cookie(renewed, ACCESS_COOKIE),
        TEMPORARY,
        NEW_PASSWORD,
      ).expect(200);
      expect(changed.body.user.mustChangePassword).toBe(false);

      const after = cookie(changed, ACCESS_COOKIE);
      await as(after).post('/customers', { name: 'Bazar Sur' }).expect(201);
      const meAfter = await as(after).get('/auth/me').expect(200);
      expect(meAfter.body.mustChangePassword).toBe(false);

      // Quedó en la auditoría quién la puso y que la cambió, sin las contraseñas.
      const audit = await prisma.auditLog.findMany({
        where: { entity: 'User', entityId: fede.id },
        orderBy: { at: 'asc' },
      });
      expect(audit.map((a) => [a.action, a.actorId])).toEqual([
        ['set-temporary-password', admin.id],
        ['replace-temporary-password', fede.id],
      ]);
      expect(JSON.stringify(audit)).not.toMatch(/temporal-del-admin|frase bastante/);
    });

    it('con una temporal, cualquier otra ruta da 403 hasta cambiarla', async () => {
      const gabi = await staff('gabi', PERMISSIONS);
      await setTemporary(gabi.id, TEMPORARY).expect(200);
      const { token } = await session(gabi.email, TEMPORARY);

      const routes = collectRoutes(join(__dirname, '..'))
        .filter((r) => !r.isPublic && r.integrationScopes.length === 0)
        .filter((r) => !ALLOWED_WITH_TEMPORARY.has(`${r.controller}.${r.handler}`))
        .filter((r) => ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method));
      expect(routes.length).toBeGreaterThan(80);

      const open: string[] = [];
      for (const route of routes) {
        const path = route.path.replace(/:[^/]+/g, 'x');
        const method = route.method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete';
        const res = await http()[method](path).set('Authorization', `Bearer ${token}`).send({});
        if (res.status !== 403 || res.body.details?.reason !== PASSWORD_CHANGE_REQUIRED) {
          open.push(`${route.method} ${route.path} → ${res.status}`);
        }
      }
      expect(open).toEqual([]);

      // Lo mínimo para cambiarla sí anda: quién es y salir (el cambio, en el caso de arriba).
      await as(token).get('/auth/me').expect(200);
      await as(token).post('/auth/logout').expect(204);
    });

    it('sigue las mismas reglas que la que elige cada usuario', async () => {
      const hugo = await staff('hugo', ['customer:read']);

      const short = await setTemporary(hugo.id, 'corta-de-11').expect(400);
      expect(JSON.stringify(short.body.details)).toContain('al menos 12 caracteres');
      await setTemporary(hugo.id, hugo.email).expect(400);
      await setTemporary('no-existe', TEMPORARY).expect(404);

      // Nada cambió: sigue entrando con la suya y sin la obligación.
      await as(hugo.token).get('/customers').expect(200);
      const { user } = await auth.login(hugo.email, PASSWORD);
      expect(user.mustChangePassword).toBe(false);
    });
  });
});
