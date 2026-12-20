'use client';

import { useCallback, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { api } from '@/lib/api-client';
import { handleApiError } from '@/lib/handle-error';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

/** El largo que acepta la API (`PATCH users/:id`), igual que al crear el usuario. */
const NAME_MAX_LENGTH = 120;

/**
 * "Cambiar el nombre" (F26·3): corrige cómo se ve la persona en el panel y en
 * la auditoría. El email, con el que entra, no cambia, y su sesión sigue.
 */
export function RenameUserDialog({
  user,
  onClose,
}: {
  user: { id: string; name: string };
  onClose: () => void;
}) {
  const router = useRouter();
  const [name, setName] = useState(user.name);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Estable: `Dialog` vuelve a enfocar su primer botón cada vez que cambia.
  const handleOpenChange = useCallback((open: boolean) => !open && onClose(), [onClose]);

  const trimmed = name.trim();

  const save = async () => {
    if (!trimmed) {
      setError('Escribí el nombre');
      return;
    }
    if (trimmed === user.name) {
      onClose();
      return;
    }
    setError(null);
    setSaving(true);
    try {
      await api(`/users/${user.id}`, { method: 'PATCH', body: { name: trimmed } });
      toast.success('Nombre cambiado.');
      router.refresh();
      onClose();
    } catch (err) {
      setError(handleApiError(err, { toast: false, fallback: 'No se pudo guardar' }));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={handleOpenChange}
      title={`Cambiar el nombre de ${user.name}`}
      description="Es el que se ve en el panel y en la auditoría. El email, con el que entra, no cambia."
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button onClick={save} disabled={saving || !trimmed}>
            {saving ? 'Guardando…' : 'Guardar'}
          </Button>
        </>
      }
    >
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Label htmlFor="userName">Nombre</Label>
        <Input
          id="userName"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={NAME_MAX_LENGTH}
          autoComplete="off"
          aria-invalid={Boolean(error)}
        />
        {error && <p className="text-xs text-destructive">{error}</p>}
      </form>
    </Dialog>
  );
}
