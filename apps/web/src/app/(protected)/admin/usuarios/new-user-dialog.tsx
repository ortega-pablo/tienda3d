'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { Plus } from 'lucide-react';
import { PASSWORD_MIN_LENGTH, createUserSchema, type CreateUserInput } from '@tienda3d/shared';
import { api } from '@/lib/api-client';
import { handleApiError } from '@/lib/handle-error';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useHasPermission } from '@/components/user-provider';

/**
 * "Nuevo usuario": la contraseña que se carga es temporal (F26·8, D50), con la
 * regla de las demás, y el usuario la cambia en su primer ingreso. El esquema
 * es el mismo que valida la API (`createUserSchema`), con sus mensajes.
 */
export function NewUserDialog({ roles }: { roles: { id: string; name: string }[] }) {
  const can = useHasPermission();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<CreateUserInput>({
    resolver: zodResolver(createUserSchema),
    defaultValues: { email: '', name: '', password: '', roleId: '' },
  });

  if (!can('user:manage')) return null;

  const onSubmit = handleSubmit(async (values) => {
    setServerError(null);
    try {
      await api('/users', { method: 'POST', body: values });
      setOpen(false);
      reset();
      router.refresh();
    } catch (err) {
      setServerError(
        handleApiError(err, { toast: false, fallback: 'No se pudo crear el usuario' }),
      );
    }
  });

  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <Plus className="h-4 w-4" />
        Nuevo usuario
      </Button>

      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-foreground/40 p-4">
          <div className="w-full max-w-md rounded-lg border bg-card shadow-lg">
            <form onSubmit={onSubmit} className="space-y-4 p-6" noValidate>
              <div>
                <h2 className="text-lg font-semibold">Nuevo usuario</h2>
                <p className="text-sm text-muted-foreground">
                  Entra con la contraseña temporal que cargues acá y, en su primer ingreso, el panel
                  le pide que elija una nueva. Pasásela en persona o por un medio de confianza: el
                  sistema no manda mails.
                </p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="name">Nombre</Label>
                <Input id="name" {...register('name')} />
                {errors.name && <p className="text-xs text-destructive">{errors.name.message}</p>}
              </div>
              <div className="space-y-2">
                <Label htmlFor="email">Email</Label>
                <Input id="email" type="email" {...register('email')} />
                {errors.email && <p className="text-xs text-destructive">{errors.email.message}</p>}
              </div>
              <div className="space-y-2">
                <Label htmlFor="password">Contraseña temporal</Label>
                <Input
                  id="password"
                  type="password"
                  autoComplete="new-password"
                  {...register('password')}
                />
                {errors.password ? (
                  <p className="text-xs text-destructive">{errors.password.message}</p>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    Al menos {PASSWORD_MIN_LENGTH} caracteres. La cambia al entrar por primera vez.
                  </p>
                )}
              </div>
              <div className="space-y-2">
                <Label htmlFor="roleId">Rol</Label>
                <select
                  id="roleId"
                  {...register('roleId')}
                  className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                >
                  <option value="">Elegí un rol…</option>
                  {roles.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
                {errors.roleId && (
                  <p className="text-xs text-destructive">{errors.roleId.message}</p>
                )}
              </div>
              {serverError && (
                <p className="rounded-md border border-destructive/30 bg-destructive/5 p-2 text-sm text-destructive">
                  {serverError}
                </p>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                  Cancelar
                </Button>
                <Button type="submit" disabled={isSubmitting}>
                  {isSubmitting ? 'Creando…' : 'Crear'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
