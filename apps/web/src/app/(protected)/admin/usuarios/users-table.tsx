'use client';

import { useCallback, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Pencil } from 'lucide-react';
import { toast } from 'sonner';
import { api, ApiError } from '@/lib/api-client';
import { formatDateTime } from '@/lib/format';
import { Button } from '@/components/ui/button';
import { useCurrentUser, useHasPermission } from '@/components/user-provider';
import { RenameUserDialog } from './rename-user-dialog';
import { TemporaryPasswordDialog } from './temporary-password-dialog';

interface UserListItem {
  id: string;
  email: string;
  name: string;
  isActive: boolean;
  mustChangePassword: boolean;
  /** Hasta cuándo no puede entrar por equivocarse la contraseña; `null` si puede (F26·3). */
  lockedUntil: string | null;
  role: { id: string; name: string };
  createdAt: string;
}
interface RoleSummary {
  id: string;
  name: string;
}

/** "Bloqueado hasta las 14:32": el bloqueo dura 15 minutos, así que alcanza con la hora. */
function lockedLabel(lockedUntil: string): string {
  const time = formatDateTime(lockedUntil, { hour: '2-digit', minute: '2-digit' });
  return `Bloqueado hasta ${time.startsWith('01:') ? 'la' : 'las'} ${time}`;
}

export function UsersTable({ users, roles }: { users: UserListItem[]; roles: RoleSummary[] }) {
  const can = useHasPermission();
  const canManage = can('user:manage');
  const me = useCurrentUser();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [temporaryFor, setTemporaryFor] = useState<UserListItem | null>(null);
  const closeTemporary = useCallback(() => setTemporaryFor(null), []);
  const [renameFor, setRenameFor] = useState<UserListItem | null>(null);
  const closeRename = useCallback(() => setRenameFor(null), []);

  const updateUser = async (id: string, data: Partial<{ roleId: string; isActive: boolean }>) => {
    setError(null);
    try {
      await api(`/users/${id}`, { method: 'PATCH', body: data });
      startTransition(() => router.refresh());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Error al guardar');
    }
  };

  /** Borra los intentos fallidos y el bloqueo: entra ya, sin esperar (F26·3). */
  const unlockUser = async (user: UserListItem) => {
    setError(null);
    try {
      await api(`/users/${user.id}/unlock`, { method: 'PATCH' });
      toast.success(`Listo: ${user.name} ya puede entrar.`);
      startTransition(() => router.refresh());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo desbloquear');
    }
  };

  return (
    <div className="overflow-x-auto">
      {error && (
        <p className="mb-3 rounded-md border border-destructive/30 bg-destructive/5 p-2 text-sm text-destructive">
          {error}
        </p>
      )}
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b text-left text-xs uppercase tracking-wider text-muted-foreground">
            <th className="py-2 pr-4 font-medium">Nombre</th>
            <th className="py-2 pr-4 font-medium">Email</th>
            <th className="py-2 pr-4 font-medium">Rol</th>
            <th className="py-2 pr-4 font-medium">Estado</th>
            <th className="py-2 font-medium" />
          </tr>
        </thead>
        <tbody className="divide-y">
          {users.map((u) => (
            <tr key={u.id} className="align-middle">
              <td className="py-3 pr-4 font-medium">
                <span className="inline-flex items-center gap-1">
                  {u.name}
                  {canManage && (
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-8 w-8 text-muted-foreground"
                      disabled={pending}
                      onClick={() => setRenameFor(u)}
                      aria-label={`Cambiar el nombre de ${u.name}`}
                      title="Cambiar el nombre"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </span>
              </td>
              <td className="py-3 pr-4 text-muted-foreground">{u.email}</td>
              <td className="py-3 pr-4">
                {canManage ? (
                  <select
                    value={u.role.id}
                    onChange={(e) => updateUser(u.id, { roleId: e.target.value })}
                    disabled={pending}
                    className="rounded border bg-background px-2 py-1 text-sm"
                  >
                    {roles.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="capitalize">{u.role.name}</span>
                )}
              </td>
              <td className="py-3 pr-4">
                <span
                  className={
                    u.isActive
                      ? 'inline-flex rounded-full bg-success/10 px-2 py-0.5 text-xs text-success'
                      : 'inline-flex rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground'
                  }
                >
                  {u.isActive ? 'Activo' : 'Inactivo'}
                </span>
                {u.mustChangePassword && (
                  <span
                    className="ml-2 inline-flex rounded-full bg-warning/10 px-2 py-0.5 text-xs text-warning"
                    title="Todavía no eligió su contraseña: al entrar se la pide el panel"
                  >
                    Contraseña temporal
                  </span>
                )}
                {u.lockedUntil && (
                  <span
                    className="ml-2 inline-flex whitespace-nowrap rounded-full bg-destructive/10 px-2 py-0.5 text-xs text-destructive"
                    title="Se equivocó la contraseña 8 veces seguidas: hasta esa hora no puede entrar"
                  >
                    {lockedLabel(u.lockedUntil)}
                  </span>
                )}
              </td>
              <td className="py-3 text-right whitespace-nowrap">
                {canManage && u.lockedUntil && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={pending}
                    onClick={() => unlockUser(u)}
                  >
                    Desbloquear
                  </Button>
                )}
                {/* La propia se cambia desde Mi perfil, con la actual. */}
                {canManage && u.id !== me.id && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={pending}
                    onClick={() => setTemporaryFor(u)}
                  >
                    Poner contraseña temporal
                  </Button>
                )}
                {canManage && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={pending}
                    onClick={() => updateUser(u.id, { isActive: !u.isActive })}
                  >
                    {u.isActive ? 'Desactivar' : 'Activar'}
                  </Button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {temporaryFor && <TemporaryPasswordDialog user={temporaryFor} onClose={closeTemporary} />}
      {renameFor && <RenameUserDialog user={renameFor} onClose={closeRename} />}
    </div>
  );
}
