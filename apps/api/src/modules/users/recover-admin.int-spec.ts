import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { PASSWORD_CHANGE_REQUIRED, UNAMBIGUOUS_ALPHABET } from '@tienda3d/shared';
import * as argon2 from 'argon2';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { HttpExceptionFilter } from '@/common/filters/http-exception.filter';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { PrismaService } from '@/common/prisma/prisma.service';
import { ACCESS_COOKIE, REFRESH_COOKIE } from '@/modules/auth/auth.cookies';
import { AuthService } from '@/modules/auth/auth.service';
import { SessionUsers } from '@/modules/auth/session-users';
import { TEST_APP_DATABASE_URL } from '../../../test/db-url';
import { truncateAll } from '../../../test/harness';
import { AdminRecoveryError, recoverAdminAccess } from './temporary-password';

const PASSWORD = 'clave-de-prueba';
const NEW_PASSWORD = 'una frase bastante larga';
const ADMIN_PERMISSIONS = ['customer:read', 'user:read', 'user:manage'];
const TEMPORARY = new RegExp(`^[${UNAMBIGUOUS_ALPHABET}]{4}(-[${UNAMBIGUOUS_ALPHABET}]{4}){3}$`);

interface Staff {
  id: string;
  email: string;
  token: string;
  refreshToken: string;
}

/**
 * F26·2 (D31): si el único admin pierde su contraseña, un comando en el
 * servidor le pone una temporal, que obliga a cambiarla al entrar, sin tocar
 * la base a mano. Se prueba la función del comando y el comando de verdad,
 * contra la base de los tests, y después se entra por el login real.
 */
describe('[int] Recuperar el acceso de un admin desde el servidor (F26·2)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let auth: AuthService;
  let sessionUsers: SessionUsers;

  const http = () => request(app.getHttpServer());
  const as = (token: string) => ({
    get: (path: string) => http().get(path).set('Authorization', `Bearer ${token}`),
    patch: (path: string, body: object) =>
      http().patch(path).set('Authorization', `Bearer ${token}`).send(body),
  });
  const cookie = (res: request.Response, name: string): string => {
    const found = ([] as string[])
      .concat(res.headers['set-cookie'] ?? [])
      .find((c) => c.startsWith(`${name}=`));
    if (!found) throw new Error(`La respuesta no puso ${name}`);
    return found.split(';')[0]!.slice(name.length + 1);
  };

  /** Una persona del taller con su propio rol, que ya entró. */
  const staff = async (name: string, keys: string[], isActive = true): Promise<Staff> => {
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
    const { accessToken, refreshToken } = await auth.login(email, PASSWORD);
    if (!isActive) await prisma.user.update({ where: { id }, data: { isActive } });
    return { id, email, token: accessToken, refreshToken };
  };

  /** Lo que el comando cambiaría de un usuario: tiene que quedar igual si falla. */
  const snapshot = (id: string) =>
    prisma.user.findUniqueOrThrow({
      where: { id },
      select: {
        passwordHash: true,
        mustChangePassword: true,
        sessionVersion: true,
        failedLoginAttempts: true,
        lockedUntil: true,
      },
    });

  /** El comando de verdad, como en el servidor, con el rol sin DDL de la API. */
  const runCommand = (...args: string[]) => {
    const root = join(__dirname, '..', '..', '..');
    return spawnSync(
      join(root, 'node_modules', '.bin', 'tsx'),
      ['scripts/recover-admin.ts', ...args],
      {
        cwd: root,
        env: { ...process.env, DATABASE_URL: TEST_APP_DATABASE_URL },
        encoding: 'utf8',
      },
    );
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    // Igual que main.ts: las cookies, la autenticación como guard global y el filtro.
    app.use(cookieParser());
    app.useGlobalGuards(new JwtAuthGuard(app.get(Reflector)));
    app.useGlobalFilters(new HttpExceptionFilter());
    // Un solo servidor en 127.0.0.1 para toda la suite (ver password-change.int-spec.ts).
    await app.listen(0, '127.0.0.1');
    prisma = app.get(PrismaService);
    auth = app.get(AuthService);
    sessionUsers = app.get(SessionUsers);
  });

  beforeEach(async () => {
    await truncateAll(prisma);
    await prisma.permission.createMany({ data: ADMIN_PERMISSIONS.map((key) => ({ key })) });
  });

  afterAll(async () => {
    await app.close();
  });

  it('le pone una temporal al admin bloqueado: entra con ella y queda obligado a cambiarla', async () => {
    const admin = await staff('admin', ADMIN_PERMISSIONS);
    await as(admin.token).get('/customers').expect(200);
    // Perdió la contraseña y la cuenta quedó bloqueada por los intentos.
    await prisma.user.update({
      where: { id: admin.id },
      data: { failedLoginAttempts: 8, lockedUntil: new Date(Date.now() + 15 * 60_000) },
    });

    const { user, password } = await recoverAdminAccess(prisma, ` ${admin.email} `);
    expect(user).toMatchObject({ id: admin.id, email: admin.email, role: 'rol-admin' });
    expect(password).toMatch(TEMPORARY);
    // La API ve el cambio cuando vence lo que recuerda de las sesiones (5 s): acá, ya.
    sessionUsers.clear();

    // Sus sesiones se cerraron y la anterior ya no entra.
    await as(admin.token).get('/customers').expect(401);
    await http()
      .post('/auth/refresh')
      .set('Cookie', `${REFRESH_COOKIE}=${admin.refreshToken}`)
      .expect(401);
    await expect(auth.login(admin.email, PASSWORD)).rejects.toThrow('Credenciales inválidas');

    // Entra con la temporal por el login real, aunque estaba bloqueada.
    const login = await http()
      .post('/auth/login')
      .send({ email: admin.email, password })
      .expect(200);
    expect(login.body.user.mustChangePassword).toBe(true);
    const token = cookie(login, ACCESS_COOKIE);
    const blocked = await as(token).get('/customers').expect(403);
    expect(blocked.body.details.reason).toBe(PASSWORD_CHANGE_REQUIRED);
    await as(token).get('/users').expect(403);

    // La cambia y vuelve a administrar.
    const changed = await as(token)
      .patch('/auth/me/password', { currentPassword: password, newPassword: NEW_PASSWORD })
      .expect(200);
    expect(changed.body.user.mustChangePassword).toBe(false);
    await as(cookie(changed, ACCESS_COOKIE)).get('/users').expect(200);

    // En la auditoría, sin usuario, desde el servidor y sin la contraseña.
    const audit = await prisma.auditLog.findMany({
      where: { entity: 'User', entityId: admin.id },
      orderBy: { at: 'asc' },
    });
    expect(audit.map((a) => [a.action, a.actorId, a.after])).toEqual([
      ['set-temporary-password', null, { via: 'server' }],
      ['replace-temporary-password', admin.id, null],
    ]);
    expect(JSON.stringify(audit)).not.toContain(password);
  });

  it('un email que no existe, un desactivado o uno que no es admin dan error y no cambian nada', async () => {
    const admin = await staff('admin', ADMIN_PERMISSIONS);
    const former = await staff('ex-admin', ADMIN_PERMISSIONS, false);
    const operator = await staff('operador', ['customer:read', 'user:read']);
    const before = await Promise.all([admin, former, operator].map((s) => snapshot(s.id)));

    await expect(recoverAdminAccess(prisma, 'nadie@plastik.local')).rejects.toThrow(
      'No hay un usuario con el email nadie@plastik.local. Admins activos: admin@plastik.local.',
    );
    await expect(recoverAdminAccess(prisma, former.email)).rejects.toThrow(
      'ex-admin@plastik.local está desactivado: no se le pone una contraseña.',
    );
    await expect(recoverAdminAccess(prisma, operator.email)).rejects.toThrow(
      'operador@plastik.local no es admin (su rol, rol-operador, no administra usuarios)',
    );
    await expect(recoverAdminAccess(prisma, operator.email)).rejects.toBeInstanceOf(
      AdminRecoveryError,
    );

    expect(await Promise.all([admin, former, operator].map((s) => snapshot(s.id)))).toEqual(before);
    expect(await prisma.auditLog.count()).toBe(0);
    expect(await prisma.refreshToken.count({ where: { revokedAt: { not: null } } })).toBe(0);
    await as(operator.token).get('/customers').expect(200);
  });

  it('el comando de verdad muestra la temporal una vez, solo por stdout, y con ella entra obligado a cambiarla', async () => {
    const admin = await staff('admin', ADMIN_PERMISSIONS);

    const run = runCommand(admin.email);
    expect(run.status).toBe(0);
    // stdout es solo la contraseña; lo demás va por stderr, sin ella.
    const password = run.stdout.trim();
    expect(run.stdout).toBe(`${password}\n`);
    expect(password).toMatch(TEMPORARY);
    expect(run.stderr).toContain(
      'Contraseña temporal para admin (admin@plastik.local, rol rol-admin).',
    );
    expect(run.stderr).toContain('Se muestra una sola vez');
    expect(run.stderr).not.toContain(password);
    sessionUsers.clear();

    const { accessToken, user } = await auth.login(admin.email, password);
    expect(user.mustChangePassword).toBe(true);
    const blocked = await as(accessToken).get('/customers').expect(403);
    expect(blocked.body.details.reason).toBe(PASSWORD_CHANGE_REQUIRED);
    await as(accessToken).get('/auth/me').expect(200);
  });

  it('el comando de verdad con un email que no existe sale con error y sin contraseña', async () => {
    const admin = await staff('admin', ADMIN_PERMISSIONS);
    const before = await snapshot(admin.id);

    const run = runCommand('nadie@plastik.local');
    expect(run.status).toBe(1);
    expect(run.stdout).toBe('');
    expect(run.stderr).toContain('No hay un usuario con el email nadie@plastik.local.');

    const usage = runCommand();
    expect(usage.status).toBe(1);
    expect(usage.stderr).toContain('Uso: recover-admin.ts <email>');

    expect(await snapshot(admin.id)).toEqual(before);
    expect(await prisma.auditLog.count()).toBe(0);
  });
});
