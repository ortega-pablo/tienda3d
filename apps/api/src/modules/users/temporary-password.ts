import { randomBytes } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { generateTemporaryPassword, newPasswordSchema } from '@tienda3d/shared';
import * as argon2 from 'argon2';
// Solo imports relativos: `scripts/recover-admin.ts` corre este archivo con tsx
// dentro de la imagen de producción, que no tiene el tsconfig de los alias `@/`
// (el Dockerfile copia este archivo y `password-policy.ts`).
import { assertNewPassword } from '../auth/password-policy';

/**
 * Las escrituras de poner una contraseña temporal (F26·1, D31), desde Usuarios
 * o desde el servidor (F26·2): la contraseña con la marca de cambiarla al
 * entrar, la versión de la sesión, que invalida sus tokens, los refresh
 * revocados y sin intentos fallidos ni bloqueo, que eran contra la anterior.
 * Valida que no sea el email; quien llama corre las escrituras en una
 * transacción, con su auditoría si va con ellas.
 */
export async function temporaryPasswordWrites(
  prisma: PrismaClient,
  user: { id: string; email: string },
  password: string,
): Promise<Prisma.PrismaPromise<unknown>[]> {
  assertNewPassword(password, user.email);
  const passwordHash = await argon2.hash(password);
  return [
    prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash,
        mustChangePassword: true,
        sessionVersion: { increment: 1 },
        failedLoginAttempts: 0,
        lockedUntil: null,
      },
    }),
    prisma.refreshToken.updateMany({
      where: { userId: user.id, revokedAt: null },
      data: { revokedAt: new Date() },
    }),
  ];
}

/** El permiso que hace admin a un usuario para el comando: el que pone las temporales de los demás. */
const ADMIN_PERMISSION = 'user:manage';

/** Un pedido al comando que no se puede cumplir: no cambió nada. */
export class AdminRecoveryError extends Error {}

export interface RecoveredAdmin {
  user: { id: string; email: string; name: string; role: string };
  /** Se muestra una sola vez: no queda guardada en ningún lado, solo su hash. */
  password: string;
}

/**
 * Recupera el acceso de un admin desde el servidor (F26·2, D31), para cuando
 * el único admin pierde su contraseña: le pone una temporal al azar, que
 * obliga a cambiarla al entrar, con la misma generación y las mismas reglas
 * que "Poner contraseña temporal" de Usuarios. Solo para un admin activo (su
 * rol tiene `user:manage`): a los demás se la pone un admin desde el panel.
 *
 * La auditoría la registra sin usuario y con `via: 'server'`, y nunca lleva la
 * contraseña. La API corre en otro proceso: lo que recuerda de las sesiones
 * vence en 5 s (`SESSION_USERS_TTL_MS`) y desde ahí ve el cambio.
 */
export async function recoverAdminAccess(
  prisma: PrismaClient,
  rawEmail: string,
): Promise<RecoveredAdmin> {
  const email = rawEmail.trim();
  const user = await prisma.user.findUnique({
    where: { email },
    include: { role: { include: { permissions: { include: { permission: true } } } } },
  });
  if (!user) {
    const admins = await prisma.user.findMany({
      where: {
        isActive: true,
        role: { permissions: { some: { permission: { key: ADMIN_PERMISSION } } } },
      },
      select: { email: true },
      orderBy: { email: 'asc' },
    });
    const list = admins.map((a) => a.email).join(', ') || 'ninguno';
    throw new AdminRecoveryError(
      `No hay un usuario con el email ${email}. Admins activos: ${list}.`,
    );
  }
  if (!user.isActive) {
    throw new AdminRecoveryError(
      `${email} está desactivado: no se le pone una contraseña. Lo reactiva un admin desde Usuarios.`,
    );
  }
  if (!user.role.permissions.some((rp) => rp.permission.key === ADMIN_PERMISSION)) {
    throw new AdminRecoveryError(
      `${email} no es admin (su rol, ${user.role.name}, no administra usuarios): la contraseña temporal se la pone un admin desde Usuarios.`,
    );
  }

  const password = generateTemporaryPassword((size) => randomBytes(size));
  newPasswordSchema.parse(password);
  await prisma.$transaction([
    ...(await temporaryPasswordWrites(prisma, user, password)),
    prisma.auditLog.create({
      data: {
        actorId: null,
        entity: 'User',
        entityId: user.id,
        action: 'set-temporary-password',
        after: { via: 'server' },
      },
    }),
  ]);
  return {
    user: { id: user.id, email: user.email, name: user.name, role: user.role.name },
    password,
  };
}
