'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { RefreshCw, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { OutboxDiscardResultDto, OutboxRetryResultDto } from '@tienda3d/shared';
import { useConfirm } from '@/components/confirm-provider';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api-client';
import { handleApiError } from '@/lib/handle-error';

/**
 * "Reintentar" y "Descartar" de los avisos abandonados (F27·9). Reintentar los
 * manda en el momento y espera la respuesta del sitio; descartar pide
 * confirmación y no borra nada: los marca para que dejen de contar.
 */
export function OutboxAlertActions({ failed }: { failed: number }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
      router.refresh();
    } catch (err) {
      handleApiError(err);
    } finally {
      setBusy(false);
    }
  };

  const retry = () =>
    run(async () => {
      const r = await api<OutboxRetryResultDto>('/web-catalog/outbox/retry', { method: 'POST' });
      if (r.failed > 0) {
        toast.error(
          `El sitio sigue sin recibir ${r.failed} aviso(s)` +
            (r.lastError ? `: ${r.lastError}.` : '.') +
            ' Revisá que esté andando y volvé a intentar.',
        );
      } else if (r.pending > 0) {
        toast.info(
          `Se entregaron ${r.delivered} aviso(s) y ${r.pending} se siguen mandando: en unos minutos se ve si llegaron.`,
        );
      } else if (r.retried === 0) {
        toast.info('No quedaban avisos abandonados.');
      } else {
        toast.success(`El sitio recibió los ${r.delivered} aviso(s).`);
      }
    });

  const discard = async () => {
    const ok = await confirm({
      title: `¿Descartar ${failed} aviso(s)?`,
      description:
        'No se van a volver a mandar. Los cambios del catálogo y de los ajustes igual se ven en la ' +
        'tienda a los 5 minutos, pero la tienda no se entera de los cambios de pedidos (cobros, ' +
        'preparación, plazos), cotizaciones ni solicitudes, y quien compró no recibe el mail. Si ' +
        'el sitio ya anda, mejor reintentalos.',
      confirmLabel: 'Descartar',
      variant: 'destructive',
    });
    if (!ok) return;
    await run(async () => {
      const r = await api<OutboxDiscardResultDto>('/web-catalog/outbox/discard', {
        method: 'POST',
      });
      toast.success(`Se descartaron ${r.discarded} aviso(s).`);
    });
  };

  return (
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="outline" onClick={retry} disabled={busy}>
        <RefreshCw className="h-4 w-4" />
        Reintentar
      </Button>
      <Button size="sm" variant="ghost" onClick={discard} disabled={busy}>
        <Trash2 className="h-4 w-4" />
        Descartar
      </Button>
    </div>
  );
}
