import { redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import { ChangePasswordForm } from '@/components/change-password-form';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { LogoutButton } from './logout-button';

/**
 * Con una contraseña temporal (F26·1, D31) el panel trae acá: la API no deja
 * hacer otra cosa hasta cambiarla. Queda fuera del layout del panel, que
 * mandaría de vuelta a esta misma pantalla.
 */
export default async function ForcedPasswordChangePage() {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  if (!user.mustChangePassword) redirect('/perfil');

  return (
    <Card className="w-full max-w-sm">
      <CardHeader className="text-center">
        <p className="text-xs uppercase tracking-widest text-muted-foreground">Tienda Plastik</p>
        <CardTitle className="text-2xl">Elegí tu contraseña</CardTitle>
        <CardDescription>
          Entraste con una contraseña temporal. Para seguir, elegí una nueva que solo sepas vos.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-center text-sm text-muted-foreground">{user.email}</p>
        <ChangePasswordForm temporary />
        <LogoutButton />
      </CardContent>
    </Card>
  );
}
