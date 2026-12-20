'use client';

import { useCallback, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { api, ApiError } from '@/lib/api-client';
import { Button } from '@/components/ui/button';
import { useCurrentUser, useHasPermission } from '@/components/user-provider';
import { TemporaryPasswordDialog } from './temporary-password-dialog';

interface UserListItem {
  id: string;
  email: string;
  name: string;
  isActive: boolean;
  mustChangePassword: boolean;
  role: { id: string; name: string };
  createdAt: string;
}
interface RoleSummary {
  id: string;
  name: string;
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

  const updateUser = async (id: string, data: Partial<{ roleId: string; isActive: boolean }>) => {
    setError(null);
    try {
      await api(`/users/${id}`, { method: 'PATCH', body: data });
      startTransition(() => router.refresh());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Error al guardar');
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
              <td className="py-3 pr-4 font-medium">{u.name}</td>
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
              </td>
              <td className="py-3 text-right whitespace-nowrap">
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
    </div>
  );
}
