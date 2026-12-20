'use client';

import { useCallback, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Copy, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { PASSWORD_MIN_LENGTH, temporaryPasswordSchema } from '@tienda3d/shared';
import { api } from '@/lib/api-client';
import { handleApiError } from '@/lib/handle-error';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

/** Sin letras ni números que se confundan al dictarla (l, 1, I, O, 0). */
const ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';

/**
 * Una contraseña al azar de 16 caracteres en grupos de 4 (unos 90 bits), con
 * el generador criptográfico del navegador. Descarta los bytes que sesgarían
 * el reparto entre los caracteres.
 */
function generatePassword(): string {
  const limit = 256 - (256 % ALPHABET.length);
  const chars: string[] = [];
  while (chars.length < 16) {
    for (const byte of crypto.getRandomValues(new Uint8Array(32))) {
      if (byte < limit && chars.length < 16) chars.push(ALPHABET[byte % ALPHABET.length]!);
    }
  }
  return chars.join('').replace(/(.{4})(?=.)/g, '$1-');
}

/**
 * "Poner contraseña temporal" (F26·1, D31): la persona entra con ella y el
 * panel la obliga a cambiarla. La API cierra sus sesiones abiertas. Sin mails
 * (D10): el admin se la pasa.
 */
export function TemporaryPasswordDialog({
  user,
  onClose,
}: {
  user: { id: string; name: string };
  onClose: () => void;
}) {
  const router = useRouter();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);
  // Estable: `Dialog` vuelve a enfocar su primer botón cada vez que cambia.
  const handleOpenChange = useCallback((open: boolean) => !open && onClose(), [onClose]);

  const save = async () => {
    const parsed = temporaryPasswordSchema.safeParse({ password });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Contraseña inválida');
      return;
    }
    setError(null);
    setSaving(true);
    try {
      await api(`/users/${user.id}/password`, { method: 'PATCH', body: parsed.data });
      setDone(true);
      router.refresh();
    } catch (err) {
      setError(handleApiError(err, { toast: false, fallback: 'No se pudo guardar' }));
    } finally {
      setSaving(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(password);
      toast.success('Contraseña copiada.');
    } catch {
      toast.error('No se pudo copiar: seleccionala y copiala a mano.');
    }
  };

  return (
    <Dialog
      open
      onOpenChange={handleOpenChange}
      title={`Contraseña temporal para ${user.name}`}
      description={
        done
          ? undefined
          : 'Entra con esta contraseña y el panel le pide que elija una nueva. Se cierran sus sesiones abiertas.'
      }
      footer={
        done ? (
          <Button onClick={onClose}>Cerrar</Button>
        ) : (
          <>
            <Button variant="outline" onClick={onClose} disabled={saving}>
              Cancelar
            </Button>
            <Button onClick={save} disabled={saving || !password}>
              {saving ? 'Guardando…' : 'Poner contraseña temporal'}
            </Button>
          </>
        )
      }
    >
      <div className="space-y-4">
        {done && (
          <p className="rounded-md border border-success/30 bg-success/5 p-3 text-sm">
            Listo. Pasale la contraseña a {user.name} en persona o por un medio de confianza: el
            sistema no manda mails. Al entrar va a tener que cambiarla.
          </p>
        )}
        <div className="space-y-2">
          <Label htmlFor="temporaryPassword">Contraseña temporal</Label>
          <div className="flex gap-2">
            <Input
              id="temporaryPassword"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              readOnly={done}
              autoComplete="off"
              spellCheck={false}
              className="font-mono"
              aria-invalid={Boolean(error)}
            />
            {!done && (
              <Button
                type="button"
                variant="outline"
                onClick={() => setPassword(generatePassword())}
                title="Generar una al azar"
              >
                <RefreshCw className="h-4 w-4" />
                Generar
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="icon"
              onClick={copy}
              disabled={!password}
              aria-label="Copiar"
              title="Copiar"
            >
              <Copy className="h-4 w-4" />
            </Button>
          </div>
          {!done && (
            <p className="text-xs text-muted-foreground">
              Al menos {PASSWORD_MIN_LENGTH} caracteres. Mejor generala al azar.
            </p>
          )}
          {error && <p className="text-xs text-destructive">{error}</p>}
        </div>
      </div>
    </Dialog>
  );
}
