import { requireUser } from '@/lib/auth';
import { ChangePasswordForm } from '@/components/change-password-form';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

/**
 * El perfil de quien entró (F26·1, D31): sus datos y "Cambiar contraseña".
 * Lo usa cualquier usuario para sí mismo, sin el permiso de Usuarios.
 */
export default async function ProfilePage() {
  const user = await requireUser();

  return (
    <div className="max-w-xl space-y-6">
      <header>
        <h1 className="text-3xl font-bold">Mi perfil</h1>
        <p className="text-muted-foreground">Tus datos y tu contraseña.</p>
      </header>

      <Card>
        <CardHeader>
          <CardTitle>{user.name}</CardTitle>
          <CardDescription>
            {user.email} · <span className="capitalize">{user.role}</span>
          </CardDescription>
        </CardHeader>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Cambiar contraseña</CardTitle>
          <CardDescription>
            Pide la actual. Al cambiarla se cierran tus sesiones en otros navegadores y equipos; en
            este seguís adentro.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ChangePasswordForm />
        </CardContent>
      </Card>
    </div>
  );
}
