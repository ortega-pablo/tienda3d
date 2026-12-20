import 'server-only';
import { cache } from 'react';
import { redirect } from 'next/navigation';
import { api, ApiError } from './api-server';

export interface AuthenticatedUser {
  id: string;
  email: string;
  name: string;
  role: string;
  permissions: string[];
  /** Tiene una contraseña temporal: la API solo le deja cambiarla (F26·1). */
  mustChangePassword: boolean;
}

/** Donde se cambia una contraseña temporal, fuera del panel (F26·1). */
export const FORCED_PASSWORD_CHANGE_PATH = '/cambiar-contrasena';

/**
 * `cache()` deduplicates the call within a single React render pass: layout +
 * page + multiple `requirePermission()` checks all share one /auth/me hit.
 * Cuts request count from N to 1 per render, which is what was tripping the
 * rate limiter when the user navigated quickly.
 */
export const getCurrentUser = cache(async (): Promise<AuthenticatedUser | null> => {
  try {
    return await api<AuthenticatedUser>('/auth/me');
  } catch (err) {
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) return null;
    throw err;
  }
});

/**
 * El usuario de una pantalla del panel. Con una contraseña temporal lo lleva
 * directo a cambiarla: hasta entonces la API no le deja hacer otra cosa.
 */
export async function requireUser(): Promise<AuthenticatedUser> {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  if (user.mustChangePassword) redirect(FORCED_PASSWORD_CHANGE_PATH);
  return user;
}

export async function requirePermission(permission: string): Promise<AuthenticatedUser> {
  const user = await requireUser();
  if (!user.permissions.includes(permission)) redirect('/dashboard');
  return user;
}

export function hasPermission(user: AuthenticatedUser, key: string): boolean {
  return user.permissions.includes(key);
}
