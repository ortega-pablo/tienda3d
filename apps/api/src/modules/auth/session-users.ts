import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/common/prisma/prisma.service';

/** Cuánto se usa lo leído de la base antes de volver a leerlo. */
export const SESSION_USERS_TTL_MS = 5_000;

/** Un usuario del panel con sesión, como lo ve cada pedido. */
export interface SessionUser {
  id: string;
  email: string;
  name: string;
  role: string;
  permissions: string[];
  /** Tiene una contraseña temporal: hasta cambiarla solo puede cambiarla (F26·1). */
  mustChangePassword: boolean;
  /** La de sus tokens vigentes: sube al cambiar la contraseña (F26·1). */
  sessionVersion: number;
}

interface Entry {
  expiresAt: number;
  user: Promise<SessionUser | null>;
}

/**
 * Quién es el usuario de cada pedido (F25·6, D30): si está activo y qué
 * permisos tiene su rol, leídos de la base y no del token. Así, sacarle un
 * permiso a un rol o desactivar a alguien vale desde su pedido siguiente, y no
 * cuando vence el token.
 *
 * Para no leer la base en cada pedido, lo leído se guarda en memoria unos
 * segundos (hay una sola instancia de la API). Los servicios de usuarios y de
 * roles lo borran con `clear()` en cada cambio, y el cambio de contraseña
 * también (F26·1); el vencimiento cubre lo que se
 * cambia por fuera de la API (una migración, el seed). Cada lectura es una sola
 * consulta, y los pedidos simultáneos del mismo usuario la comparten.
 */
@Injectable()
export class SessionUsers {
  /** Una entrada por usuario que entró: no crece más que la tabla de usuarios. */
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly prisma: PrismaService) {}

  /** El usuario activo con ese id, o `null` si no existe o está desactivado. */
  get(userId: string): Promise<SessionUser | null> {
    const now = Date.now();
    const cached = this.entries.get(userId);
    if (cached && cached.expiresAt > now) return cached.user;

    // Se guarda la promesa, no el resultado: si `clear()` llega mientras se
    // lee, esta lectura ya no queda guardada y la próxima vuelve a la base.
    const entry: Entry = { expiresAt: now + SESSION_USERS_TTL_MS, user: this.load(userId) };
    this.entries.set(userId, entry);
    // Un error de la base no se guarda: el pedido siguiente vuelve a probar.
    entry.user.catch(() => {
      if (this.entries.get(userId) === entry) this.entries.delete(userId);
    });
    return entry.user;
  }

  /** Olvida todo lo leído: se llama después de cambiar un usuario, un rol o sus permisos. */
  clear(): void {
    this.entries.clear();
  }

  private async load(userId: string): Promise<SessionUser | null> {
    const rows = await this.prisma.$queryRaw<SessionUser[]>`
      SELECT u."id", u."email", u."name", r."name" AS "role",
             u."mustChangePassword", u."sessionVersion",
             COALESCE(
               array_agg(p."key" ORDER BY p."key") FILTER (WHERE p."key" IS NOT NULL),
               '{}'::text[]
             ) AS "permissions"
        FROM "users" u
        JOIN "roles" r ON r."id" = u."roleId"
        LEFT JOIN "role_permissions" rp ON rp."roleId" = r."id"
        LEFT JOIN "permissions" p ON p."id" = rp."permissionId"
       WHERE u."id" = ${userId} AND u."isActive"
       GROUP BY u."id", r."id"`;
    return rows[0] ?? null;
  }
}
