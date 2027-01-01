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
import { truncateAll } from '../../../test/harness';
import { ACCESS_COOKIE } from '../auth/auth.cookies';
import { AuthService } from '../auth/auth.service';

const ADMIN_PASSWORD = 'clave-del-admin-de-prueba';
const TEMPORARY = 'temporal-de-12';
const NEW_PASSWORD = 'una frase bastante larga';

interface Issue {
  path: string;
  message: string;
}

/**
 * F26·8 (D50, D51): la contraseña con la que el admin da de alta a alguien es
 * temporal y sigue la regla de las demás (al menos 12 caracteres, no el email),
 * con los mensajes en castellano; el usuario nuevo la cambia en su primer
 * ingreso, como con la temporal de F26·1. El alta va por HTTP, como la manda
 * Usuarios, y el primer ingreso por el login real.
 */
describe('[int] El alta de un usuario arranca con una contraseña temporal (F26·8)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let adminToken: string;
  let adminId: string;
  let roleId: string;

  const http = () => request(app.getHttpServer());
  const as = (token: string) => ({
    get: (path: string) => http().get(path).set('Authorization', `Bearer ${token}`),
    post: (path: string, body: object) =>
      http().post(path).set('Authorization', `Bearer ${token}`).send(body),
    patch: (path: string, body: object) =>
      http().patch(path).set('Authorization', `Bearer ${token}`).send(body),
  });
  const createUser = (body: object) => as(adminToken).post('/users', body);
  const newUser = (email: string, password: string) => ({ email, name: 'Ana', password, roleId });
  const issues = (res: request.Response) => (res.body.details as { issues: Issue[] }).issues;
  /** El valor de una cookie que puso la respuesta. */
  const cookie = (res: request.Response, name: string): string => {
    const found = ([] as string[])
      .concat(res.headers['set-cookie'] ?? [])
      .find((c) => c.startsWith(`${name}=`));
    if (!found) throw new Error(`La respuesta no puso ${name}`);
    return found.split(';')[0]!.slice(name.length + 1);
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

    await truncateAll(prisma);
    const keys = ['user:read', 'user:manage', 'customer:read', 'customer:write'];
    await prisma.permission.createMany({ data: keys.map((key) => ({ key })) });
    const permissions = await prisma.permission.findMany();
    const role = (name: string, only: string[]) =>
      prisma.role.create({
        data: {
          name,
          permissions: {
            create: permissions
              .filter((p) => only.includes(p.key))
              .map((p) => ({ permissionId: p.id })),
          },
        },
      });
    const adminRole = await role('admin-prueba', keys);
    ({ id: roleId } = await role('taller', ['customer:read', 'customer:write']));
    ({ id: adminId } = await prisma.user.create({
      data: {
        email: 'admin@plastik.local',
        name: 'Admin',
        passwordHash: await argon2.hash(ADMIN_PASSWORD),
        roleId: adminRole.id,
      },
    }));
    ({ accessToken: adminToken } = await app
      .get(AuthService)
      .login('admin@plastik.local', ADMIN_PASSWORD));
  });

  afterAll(async () => {
    await app.close();
  });

  it('con 11 caracteres responde 400 con el mensaje en castellano y no lo crea', async () => {
    const res = await createUser(newUser('ana@plastik.local', 'temporal-11')).expect(400);

    expect(issues(res)).toEqual([
      { path: 'password', message: 'La contraseña tiene que tener al menos 12 caracteres' },
    ]);
    expect(await prisma.user.count({ where: { email: 'ana@plastik.local' } })).toBe(0);
  });

  it('el email y los demás campos también avisan en castellano', async () => {
    const res = await createUser({
      email: 'no-es-un-email',
      name: '',
      password: TEMPORARY,
      roleId: '',
    }).expect(400);

    expect(issues(res)).toEqual([
      { path: 'email', message: 'Escribí un email válido' },
      { path: 'name', message: 'Escribí el nombre' },
      { path: 'roleId', message: 'Elegí un rol' },
    ]);
    expect(await prisma.user.count()).toBe(1); // solo el admin
  });

  it('la contraseña no puede ser el email, como la temporal que pone el admin', async () => {
    const res = await createUser(
      newUser('beto.gomez.ramos@plastik.local', 'beto.gomez.ramos'),
    ).expect(400);

    expect(res.body.message).toBe('La contraseña no puede ser el email');
    expect(await prisma.user.count({ where: { email: { startsWith: 'beto' } } })).toBe(0);
  });

  it('con 12 se crea, con la marca de contraseña temporal', async () => {
    const res = await createUser(newUser('carla@plastik.local', TEMPORARY)).expect(201);

    expect(res.body).toMatchObject({
      email: 'carla@plastik.local',
      mustChangePassword: true,
      role: { id: roleId },
    });
    const list = await as(adminToken).get('/users').expect(200);
    expect(list.body).toContainEqual(
      expect.objectContaining({ email: 'carla@plastik.local', mustChangePassword: true }),
    );
  });

  it('en su primer ingreso tiene que cambiar la contraseña, y después entra', async () => {
    const created = await createUser(newUser('dario@plastik.local', TEMPORARY)).expect(201);
    const id = created.body.id as string;

    // Entra con la temporal por el login real, y el panel sabe que tiene que cambiarla.
    const login = await http()
      .post('/auth/login')
      .send({ email: 'dario@plastik.local', password: TEMPORARY })
      .expect(200);
    expect(login.body.user.mustChangePassword).toBe(true);
    const token = cookie(login, ACCESS_COOKIE);

    // Tiene el permiso, pero hasta cambiarla no puede usarlo.
    const blocked = await as(token).get('/customers').expect(403);
    expect(blocked.body.details.reason).toBe(PASSWORD_CHANGE_REQUIRED);

    const changed = await as(token)
      .patch('/auth/me/password', { currentPassword: TEMPORARY, newPassword: NEW_PASSWORD })
      .expect(200);
    expect(changed.body.user.mustChangePassword).toBe(false);
    await as(cookie(changed, ACCESS_COOKIE)).get('/customers').expect(200);

    // En la auditoría: el alta del admin y el cambio de la temporal, sin las contraseñas.
    const audit = await prisma.auditLog.findMany({
      where: { entity: 'User', entityId: id },
      orderBy: { at: 'asc' },
    });
    expect(audit.map((a) => [a.action, a.actorId])).toEqual([
      ['create', adminId],
      ['replace-temporary-password', id],
    ]);
    expect(JSON.stringify(audit)).not.toMatch(/temporal-de-12|frase bastante/);
  });
});
