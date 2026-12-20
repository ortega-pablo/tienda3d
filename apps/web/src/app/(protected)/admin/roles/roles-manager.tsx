'use client';

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Pencil, Plus, Save, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { api, ApiError } from '@/lib/api-client';
import { handleApiError } from '@/lib/handle-error';
import { useConfirm } from '@/components/confirm-provider';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useHasPermission } from '@/components/user-provider';

interface RoleDto {
  id: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  permissions: string[];
  userCount: number;
}
interface PermissionDto {
  key: string;
  description: string | null;
}

function groupKey(key: string): string {
  return key.split(':')[0] ?? 'otros';
}

/**
 * Por qué un rol no se puede borrar, o null si se puede: lo mismo que rechaza
 * la API (F26·4). Los del sistema tampoco se renombran.
 */
function whyNotDeletable(role: RoleDto): string | null {
  if (role.isSystem) return 'Del sistema: no se renombra ni se borra.';
  if (role.userCount === 1) return 'Para borrarlo, pasá a otro rol al usuario que lo tiene.';
  if (role.userCount > 1) {
    return `Para borrarlo, pasá a otro rol a los ${role.userCount} usuarios que lo tienen.`;
  }
  return null;
}

interface Renaming {
  role: RoleDto;
  name: string;
  error: string | null;
}

export function RolesManager({
  initialRoles,
  permissions,
}: {
  initialRoles: RoleDto[];
  permissions: PermissionDto[];
}) {
  const can = useHasPermission();
  const canManage = can('role:manage');
  const router = useRouter();
  const confirm = useConfirm();
  // La matriz vive en el estado (los tildes sin guardar), y `router.refresh()`
  // no lo reemplaza: crear, renombrar y borrar lo actualizan con lo que
  // responde la API, sin perder lo que se tildó en otras columnas.
  const [roles, setRoles] = useState(initialRoles);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newRoleName, setNewRoleName] = useState('');
  const [renaming, setRenaming] = useState<Renaming | null>(null);
  const nameInput = useRef<HTMLInputElement>(null);

  // Estable: `Dialog` vuelve a enfocar cada vez que cambia esta función, y una
  // nueva en cada tecla sacaría el cursor del campo.
  const closeRename = useCallback((open: boolean) => {
    if (!open) setRenaming(null);
  }, []);

  // `Dialog` enfoca su primer botón al abrir; esto corre después y deja el
  // nombre seleccionado, listo para escribir el nuevo.
  const renamingId = renaming?.role.id;
  useEffect(() => {
    if (!renamingId) return;
    const t = setTimeout(() => nameInput.current?.select(), 0);
    return () => clearTimeout(t);
  }, [renamingId]);

  const grouped = useMemo(() => {
    const map = new Map<string, PermissionDto[]>();
    for (const p of permissions) {
      const k = groupKey(p.key);
      const arr = map.get(k);
      if (arr) arr.push(p);
      else map.set(k, [p]);
    }
    return Array.from(map.entries()).sort(([a], [b]) => a.localeCompare(b));
  }, [permissions]);

  const togglePermission = (roleId: string, key: string) => {
    setRoles((prev) =>
      prev.map((r) =>
        r.id === roleId
          ? {
              ...r,
              permissions: r.permissions.includes(key)
                ? r.permissions.filter((p) => p !== key)
                : [...r.permissions, key],
            }
          : r,
      ),
    );
  };

  const savePermissions = async (role: RoleDto) => {
    setError(null);
    setSavingId(role.id);
    try {
      await api(`/roles/${role.id}/permissions`, {
        method: 'PUT',
        body: { permissions: role.permissions },
      });
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudieron guardar los permisos');
    } finally {
      setSavingId(null);
    }
  };

  const createRole = async () => {
    setError(null);
    try {
      const role = await api<RoleDto>('/roles', {
        method: 'POST',
        body: { name: newRoleName.trim() },
      });
      setRoles((prev) => [...prev, role]);
      setNewRoleName('');
      router.refresh();
    } catch (err) {
      setError(handleApiError(err, { toast: false, fallback: 'No se pudo crear el rol' }));
    }
  };

  const renameRole = async () => {
    if (!renaming) return;
    const name = renaming.name.trim();
    if (name === renaming.role.name) {
      setRenaming(null);
      return;
    }
    setBusy(true);
    try {
      const updated = await api<RoleDto>(`/roles/${renaming.role.id}`, {
        method: 'PATCH',
        body: { name },
      });
      setRoles((prev) => prev.map((r) => (r.id === updated.id ? { ...r, name: updated.name } : r)));
      setRenaming(null);
      toast.success(`Rol renombrado a "${updated.name}"`);
      router.refresh();
    } catch (err) {
      const message = handleApiError(err, {
        toast: false,
        fallback: 'No se pudo renombrar el rol',
      });
      setRenaming((current) => current && { ...current, error: message });
    } finally {
      setBusy(false);
    }
  };

  const removeRole = async (role: RoleDto) => {
    const ok = await confirm({
      title: `¿Borrar el rol "${role.name}"?`,
      description: 'No lo tiene ningún usuario. Se borra con sus permisos y no se puede deshacer.',
      confirmLabel: 'Borrar',
      variant: 'destructive',
    });
    if (!ok) return;
    setError(null);
    setBusy(true);
    try {
      await api(`/roles/${role.id}`, { method: 'DELETE' });
      setRoles((prev) => prev.filter((r) => r.id !== role.id));
      toast.success(`Rol "${role.name}" borrado`);
      router.refresh();
    } catch (err) {
      // Si alguien le asignó un usuario mientras tanto, la API dice cuántos lo tienen.
      setError(handleApiError(err, { toast: false, fallback: 'No se pudo borrar el rol' }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {error && (
        <p className="rounded-md border border-destructive/30 bg-destructive/5 p-2 text-sm text-destructive">
          {error}
        </p>
      )}

      {canManage && (
        <div className="flex items-end gap-2">
          <div className="flex-1 space-y-2">
            <Label htmlFor="newRole">Nombre del nuevo rol</Label>
            <Input
              id="newRole"
              placeholder="Ej. cliente-mayorista-A"
              value={newRoleName}
              maxLength={60}
              onChange={(e) => setNewRoleName(e.target.value)}
            />
          </div>
          <Button onClick={createRole} disabled={!newRoleName.trim()}>
            <Plus className="h-4 w-4" />
            Crear rol
          </Button>
        </div>
      )}

      <div className="overflow-x-auto rounded-md border">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b bg-muted/50">
              <th className="sticky left-0 z-10 w-64 bg-muted/50 p-3 text-left font-medium">
                Permiso
              </th>
              {roles.map((r) => {
                const reason = whyNotDeletable(r);
                const reasonId = `rol-${r.id}-motivo`;
                return (
                  <th key={r.id} className="min-w-[180px] p-3 text-left align-top font-medium">
                    <div className="flex flex-col gap-1">
                      <div className="flex items-center gap-2">
                        <span className="capitalize">{r.name}</span>
                        {r.isSystem && (
                          <span className="rounded bg-secondary px-1.5 py-0.5 text-[10px] uppercase text-secondary-foreground">
                            sistema
                          </span>
                        )}
                      </div>
                      <span className="text-xs font-normal text-muted-foreground">
                        {r.userCount} usuarios · {r.permissions.length} permisos
                      </span>
                      {canManage && (
                        <div className="mt-1 flex items-center gap-1">
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7"
                            disabled={savingId === r.id}
                            onClick={() => savePermissions(r)}
                          >
                            <Save className="h-3 w-3" />
                            {savingId === r.id ? 'Guardando…' : 'Guardar'}
                          </Button>
                          {!r.isSystem && (
                            <>
                              <Button
                                size="icon"
                                variant="ghost"
                                className="h-7 w-7"
                                aria-label={`Renombrar ${r.name}`}
                                title="Renombrar"
                                disabled={busy}
                                onClick={() => setRenaming({ role: r, name: r.name, error: null })}
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </Button>
                              <Button
                                size="icon"
                                variant="ghost"
                                className="h-7 w-7"
                                aria-label={`Borrar ${r.name}`}
                                aria-describedby={reason ? reasonId : undefined}
                                title="Borrar"
                                disabled={busy || reason !== null}
                                onClick={() => removeRole(r)}
                              >
                                <Trash2 className="h-3.5 w-3.5 text-destructive" />
                              </Button>
                            </>
                          )}
                        </div>
                      )}
                      {canManage && reason && (
                        <p
                          id={reasonId}
                          className="max-w-[200px] text-xs font-normal text-muted-foreground"
                        >
                          {reason}
                        </p>
                      )}
                    </div>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {grouped.map(([groupName, perms]) => (
              <Fragment key={groupName}>
                <tr className="border-b bg-muted/20">
                  <td
                    colSpan={roles.length + 1}
                    className="px-3 py-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground"
                  >
                    {groupName}
                  </td>
                </tr>
                {perms.map((p) => (
                  <tr key={p.key} className="border-b last:border-b-0">
                    <td className="sticky left-0 bg-card p-3 align-top">
                      <div className="font-mono text-xs">{p.key}</div>
                      {p.description && p.description !== p.key && (
                        <div className="text-xs text-muted-foreground">{p.description}</div>
                      )}
                    </td>
                    {roles.map((r) => (
                      <td key={`${r.id}-${p.key}`} className="p-3">
                        <Checkbox
                          checked={r.permissions.includes(p.key)}
                          onChange={() => togglePermission(r.id, p.key)}
                          disabled={!canManage}
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>

      <Dialog
        open={renaming !== null}
        onOpenChange={closeRename}
        title="Renombrar rol"
        description={
          renaming
            ? `Quienes tienen "${renaming.role.name}" siguen con el rol y sus permisos.`
            : undefined
        }
        footer={
          <>
            <Button variant="outline" onClick={() => setRenaming(null)} disabled={busy}>
              Cancelar
            </Button>
            <Button onClick={renameRole} disabled={busy || !renaming?.name.trim()}>
              {busy ? 'Guardando…' : 'Guardar'}
            </Button>
          </>
        }
      >
        {renaming && (
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!busy && renaming.name.trim()) void renameRole();
            }}
          >
            <Label htmlFor="rol-nombre">Nombre</Label>
            <Input
              ref={nameInput}
              id="rol-nombre"
              value={renaming.name}
              maxLength={60}
              aria-invalid={renaming.error ? true : undefined}
              aria-describedby={renaming.error ? 'rol-nombre-error' : undefined}
              onChange={(e) => setRenaming({ ...renaming, name: e.target.value, error: null })}
            />
            {renaming.error && (
              <p id="rol-nombre-error" role="alert" className="text-sm text-destructive">
                {renaming.error}
              </p>
            )}
          </form>
        )}
      </Dialog>
    </div>
  );
}
