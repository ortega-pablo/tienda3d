import { redirect } from 'next/navigation';
import { FORCED_PASSWORD_CHANGE_PATH, getCurrentUser } from '@/lib/auth';
import { LoginForm } from './login-form';

export default async function LoginPage() {
  const user = await getCurrentUser();
  if (user) redirect(user.mustChangePassword ? FORCED_PASSWORD_CHANGE_PATH : '/dashboard');
  return <LoginForm />;
}
