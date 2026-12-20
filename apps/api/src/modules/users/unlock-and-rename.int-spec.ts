import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import * as argon2 from 'argon2';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { HttpExceptionFilter } from '@/common/filters/http-exception.filter';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { PrismaService } from '@/common/prisma/prisma.service';
import { truncateAll } from '../../../test/harness';
import { AuthService } from '../auth/auth.service';

const PASSWORD = 'clave-de-prueba';
const WRONG = 'no-es-la-mia';
const PERMISSIONS = ['customer:read', 'user:read', 'user:manage'];
/** Lo que dura el bloqueo después de 8 intentos fallidos (`AuthService`). */
const LOCKOUT_MS = 15 * 60_000;

interface Staff {
  id: string;
  email: string;
  token: string;
}

interface ListedUser {
  id: string;
  email: string;
  name: string;
  lockedUntil: string | null;
}

/**
 * F26·3: el admin desbloquea a quien se equivocó la contraseña 8 veces, sin
 * que espere los 15 minutos, y le corrige el nombre. La lista de Usuarios dice
 * quién está bloqueado y hasta cuándo. Los intentos fallidos van por el
 * servicio, para no gastar el límite de 10 por minuto del login; la entrada
 * después de desbloquear, por el login real.
 */
describe('[int] Desbloquear y renombrar usuarios (F26·3)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let admin: Staff;

  const http = () => request(app.getHttpServer());
  const as = (token: string) => ({
    get: (path: string) => http().get(path).set('Authorization', `Bearer ${token}`),
    patch: (path: string, body?: object) => {
      const req = http().patch(path).set('Authorization', `Bearer ${token}`);
      return body ? req.send(body) : req;
    },
  });
  const unlock = (token: string, userId: string) => as(token).patch(`/users/${userId}/unlock`);
  /** Cómo aparece un usuario en la lista de Usuarios. */
  const listed = async (userId: string, token = admin.token): Promise<ListedUser> => {
    const res = await as(token).get('/users').expect(200);
    const user = (res.body as ListedUser[]).find((u) => u.id === userId);
    if (!user) throw new Error(`La lista no trae a ${userId}`);
    return user;
  };
  const failLogins = async (email: string, times: number) => {
    for (let i = 0; i < times; i++) {
      await expect(auth.login(email, WRONG)).rejects.toThrow('Credenciales inválidas');
    }
  };
  const failedAttempts = async (userId: string) =>
    (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).failedLoginAttempts;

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
    const { accessToken } = await auth.login(email, PASSWORD);
    return { id, email, token: accessToken };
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

  describe('desbloquear', () => {
    it('un usuario bloqueado entra después de desbloquearlo', async () => {
      const ana = await staff('ana', ['customer:read']);
      const from = Date.now();
      await failLogins(ana.email, 8);
      const to = Date.now();

      // Bloqueada: ni con la contraseña correcta entra.
      await expect(auth.login(ana.email, PASSWORD)).rejects.toThrow('Credenciales inválidas');

      // La lista dice que está bloqueada y hasta cuándo: 15 minutos desde el último intento.
      const locked = await listed(ana.id);
      expect(locked.lockedUntil).not.toBeNull();
      const until = new Date(locked.lockedUntil!).getTime();
      expect(until).toBeGreaterThanOrEqual(from + LOCKOUT_MS);
      expect(until).toBeLessThanOrEqual(to + LOCKOUT_MS);
      expect((await listed(admin.id)).lockedUntil).toBeNull();

      const res = await unlock(admin.token, ana.id).expect(200);
      expect(res.body).toMatchObject({ id: ana.id, email: ana.email, lockedUntil: null });
      expect((await listed(ana.id)).lockedUntil).toBeNull();

      // Entra por el login real, con su contraseña de siempre.
      const login = await http()
        .post('/auth/login')
        .send({ email: ana.email, password: PASSWORD })
        .expect(200);
      expect(login.body.user).toMatchObject({ email: ana.email, mustChangePassword: false });

      // Quedó en la auditoría quién la desbloqueó y cómo estaba.
      const audit = await prisma.auditLog.findMany({ where: { entity: 'User', entityId: ana.id } });
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        action: 'unlock',
        actorId: admin.id,
        before: { failedLoginAttempts: 0, lockedUntil: locked.lockedUntil },
      });
    });

    it('borra también los intentos fallidos: vuelve a tener 8', async () => {
      const beto = await staff('beto', ['customer:read']);
      await failLogins(beto.email, 5);
      expect(await failedAttempts(beto.id)).toBe(5);
      // Con 5 todavía no está bloqueado.
      expect((await listed(beto.id)).lockedUntil).toBeNull();

      await unlock(admin.token, beto.id).expect(200);
      expect(await failedAttempts(beto.id)).toBe(0);

      // Sin desbloquear, el tercero de estos lo habría bloqueado (5 + 3 = 8).
      await failLogins(beto.email, 7);
      await expect(auth.login(beto.email, PASSWORD)).resolves.toBeDefined();
    });

    it('un bloqueo que ya venció no aparece en la lista', async () => {
      const carla = await staff('carla', ['customer:read']);
      await prisma.user.update({
        where: { id: carla.id },
        data: { lockedUntil: new Date(Date.now() - 60_000) },
      });

      expect((await listed(carla.id)).lockedUntil).toBeNull();
      await expect(auth.login(carla.email, PASSWORD)).resolves.toBeDefined();
    });

    it('pide user:manage; con user:read solo se ve el bloqueo', async () => {
      const dario = await staff('dario', ['customer:read', 'user:read']);
      const eva = await staff('eva', ['customer:read']);
      await failLogins(eva.email, 8);

      expect((await listed(eva.id, dario.token)).lockedUntil).not.toBeNull();
      await unlock(dario.token, eva.id).expect(403);
      await expect(auth.login(eva.email, PASSWORD)).rejects.toThrow('Credenciales inválidas');
      expect(await prisma.auditLog.count({ where: { entityId: eva.id } })).toBe(0);

      await unlock(admin.token, 'no-existe').expect(404);
    });
  });

  describe('renombrar', () => {
    it('el admin corrige el nombre: se ve en la lista y en la sesión de la persona', async () => {
      const fede = await staff('fede', ['customer:read']);

      const res = await as(admin.token)
        .patch(`/users/${fede.id}`, { name: 'Federico Gómez' })
        .expect(200);
      expect(res.body).toMatchObject({
        id: fede.id,
        name: 'Federico Gómez',
        email: fede.email,
        lockedUntil: null,
      });
      expect((await listed(fede.id)).name).toBe('Federico Gómez');

      // Su sesión ya lo ve (es el nombre de arriba a la derecha del panel), y
      // sigue entrando con el mismo email y la misma contraseña.
      const me = await as(fede.token).get('/auth/me').expect(200);
      expect(me.body.name).toBe('Federico Gómez');
      await expect(auth.login(fede.email, PASSWORD)).resolves.toBeDefined();
    });

    it('no queda vacío ni pasa de 120 caracteres, y pide user:manage', async () => {
      const gabi = await staff('gabi', ['customer:read', 'user:read']);

      await as(admin.token).patch(`/users/${gabi.id}`, { name: '' }).expect(400);
      await as(admin.token)
        .patch(`/users/${gabi.id}`, { name: 'x'.repeat(121) })
        .expect(400);
      await as(gabi.token).patch(`/users/${gabi.id}`, { name: 'Gabriela' }).expect(403);

      expect((await listed(gabi.id)).name).toBe('gabi');
    });
  });
});
