'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/api-client';
import { Button } from '@/components/ui/button';

/** Salir sin cambiar la contraseña temporal: vuelve al ingreso. */
export function LogoutButton() {
  const router = useRouter();
  const [loading, setLoading] = useState(false);

  const logout = async () => {
    setLoading(true);
    try {
      await api('/auth/logout', { method: 'POST' });
    } finally {
      router.replace('/login');
      router.refresh();
    }
  };

  return (
    <Button variant="ghost" className="w-full" onClick={logout} disabled={loading}>
      Salir
    </Button>
  );
}
