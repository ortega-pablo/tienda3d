'use client';

import { useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';

/**
 * "Reactivar" de lo que quedó inactivo por tener historia al borrarlo (F26·5):
 * productos, insumos y proveedores. Cada listado hace su pedido y pone al día
 * su fila; el botón solo se deshabilita mientras tanto.
 */
export function ReactivateButton({
  onReactivate,
  title,
}: {
  onReactivate: () => Promise<void>;
  /** Qué más vuelve con él, si vuelve algo más (los colores de un filamento). */
  title?: string;
}) {
  const [pending, setPending] = useState(false);

  const run = async () => {
    setPending(true);
    try {
      await onReactivate();
    } finally {
      setPending(false);
    }
  };

  return (
    <Button variant="ghost" size="sm" onClick={run} disabled={pending} title={title}>
      {pending ? <Spinner size="sm" /> : <RotateCcw className="h-4 w-4" />}
      Reactivar
    </Button>
  );
}
