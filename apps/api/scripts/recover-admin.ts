/**
 * Recupera el acceso de un admin desde el servidor (plan F26·2, D31), para
 * cuando el único admin pierde su contraseña: le pone una temporal al azar, la
 * muestra UNA vez y obliga a cambiarla al entrar. Cierra sus sesiones y levanta
 * el bloqueo por intentos, como "Poner contraseña temporal" de Usuarios. Solo
 * para admins (su rol tiene `user:manage`): a los demás se la pone un admin
 * desde el panel.
 *
 *   pnpm admin:recover <email>
 *
 * En el ecosistema, dentro del contenedor de la API:
 *   docker compose exec -T tienda3d-api sh scripts/with-secrets.sh \
 *     ./node_modules/.bin/tsx scripts/recover-admin.ts <email>
 *
 * La contraseña sale solo por stdout y no queda en ningún log: no redirigirla a
 * un archivo.
 */
import '../src/common/config/load-secret-files';
import { PrismaClient } from '@prisma/client';
import { recoverAdminAccess } from '../src/modules/users/temporary-password';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const email = args[0]?.trim();
  if (args.length !== 1 || !email) throw new Error('Uso: recover-admin.ts <email>');

  const prisma = new PrismaClient();
  try {
    const { user, password } = await recoverAdminAccess(prisma, email);
    console.error(`Contraseña temporal para ${user.name} (${user.email}, rol ${user.role}).`);
    console.error(
      'Al entrar, el panel le pide elegir una nueva. Sus sesiones abiertas se cerraron.',
    );
    console.error('Se muestra una sola vez: pasala por un medio de confianza y no la guardes.');
    // Solo la contraseña por stdout, al final.
    console.log(password);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
