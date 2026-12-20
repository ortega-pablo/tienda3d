'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { zodResolver } from '@hookform/resolvers/zod';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { changeOwnPasswordSchema, PASSWORD_MIN_LENGTH } from '@tienda3d/shared';
import { api } from '@/lib/api-client';
import { handleApiError } from '@/lib/handle-error';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

const schema = changeOwnPasswordSchema
  .extend({ confirmPassword: z.string() })
  .refine((v) => v.confirmPassword === v.newPassword, {
    path: ['confirmPassword'],
    message: 'No coincide con la contraseña nueva',
  });
type FormValues = z.infer<typeof schema>;

/**
 * Cambiar la contraseña propia (F26·1, D31), desde el perfil o, con una
 * contraseña temporal, desde la pantalla que obliga a cambiarla. La API cierra
 * las otras sesiones; esta sigue con las cookies nuevas que pone la respuesta.
 */
export function ChangePasswordForm({ temporary = false }: { temporary?: boolean }) {
  const router = useRouter();
  const [serverError, setServerError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { currentPassword: '', newPassword: '', confirmPassword: '' },
  });

  const onSubmit = handleSubmit(async ({ currentPassword, newPassword }) => {
    setServerError(null);
    try {
      await api('/auth/me/password', {
        method: 'PATCH',
        body: { currentPassword, newPassword },
      });
      reset();
      toast.success(
        temporary
          ? 'Listo, ya tenés tu contraseña.'
          : 'Contraseña cambiada. Se cerraron tus otras sesiones.',
      );
      if (temporary) router.replace('/dashboard');
      router.refresh();
    } catch (err) {
      setServerError(handleApiError(err, { toast: false, fallback: 'No se pudo cambiar' }));
    }
  });

  return (
    <form onSubmit={onSubmit} className="space-y-4" noValidate>
      <div className="space-y-2">
        <Label htmlFor="currentPassword">
          {temporary ? 'Contraseña temporal' : 'Contraseña actual'}
        </Label>
        <Input
          id="currentPassword"
          type="password"
          autoComplete="current-password"
          autoFocus={temporary}
          {...register('currentPassword')}
          aria-invalid={Boolean(errors.currentPassword)}
        />
        {errors.currentPassword && (
          <p className="text-xs text-destructive">{errors.currentPassword.message}</p>
        )}
      </div>
      <div className="space-y-2">
        <Label htmlFor="newPassword">Contraseña nueva</Label>
        <Input
          id="newPassword"
          type="password"
          autoComplete="new-password"
          {...register('newPassword')}
          aria-invalid={Boolean(errors.newPassword)}
          aria-describedby="newPasswordHint"
        />
        <p id="newPasswordHint" className="text-xs text-muted-foreground">
          Al menos {PASSWORD_MIN_LENGTH} caracteres. Una frase de varias palabras es fácil de
          recordar y difícil de adivinar.
        </p>
        {errors.newPassword && (
          <p className="text-xs text-destructive">{errors.newPassword.message}</p>
        )}
      </div>
      <div className="space-y-2">
        <Label htmlFor="confirmPassword">Repetí la contraseña nueva</Label>
        <Input
          id="confirmPassword"
          type="password"
          autoComplete="new-password"
          {...register('confirmPassword')}
          aria-invalid={Boolean(errors.confirmPassword)}
        />
        {errors.confirmPassword && (
          <p className="text-xs text-destructive">{errors.confirmPassword.message}</p>
        )}
      </div>
      {serverError && (
        <p className="rounded-md border border-destructive/30 bg-destructive/5 p-2 text-sm text-destructive">
          {serverError}
        </p>
      )}
      <Button type="submit" className={temporary ? 'w-full' : undefined} disabled={isSubmitting}>
        {isSubmitting ? 'Guardando…' : 'Cambiar contraseña'}
      </Button>
    </form>
  );
}
