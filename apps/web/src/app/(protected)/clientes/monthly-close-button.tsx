'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { CalendarCheck } from 'lucide-react';
import { useConfirm } from '@/components/confirm-provider';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import { api } from '@/lib/api-client';
import { handleApiError } from '@/lib/handle-error';
import type { MonthlyCloseSummaryDto } from './types';

const AR_TIMEZONE = 'America/Argentina/Buenos_Aires';

/** "noviembre de 2026", de un primer día de mes en UTC (como lo manda la API). */
function monthLabel(monthStart: Date): string {
  return new Intl.DateTimeFormat('es-AR', {
    timeZone: 'UTC',
    month: 'long',
    year: 'numeric',
  }).format(monthStart);
}

/** El mes que cierra el botón: el anterior al de hoy en Argentina, como la API. */
function previousMonthLabel(now: Date): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: AR_TIMEZONE,
    year: 'numeric',
    month: 'numeric',
  }).formatToParts(now);
  const year = Number(parts.find((p) => p.type === 'year')?.value);
  const month = Number(parts.find((p) => p.type === 'month')?.value);
  return monthLabel(new Date(Date.UTC(year, month - 2, 1)));
}

const units = (n: number) => n.toLocaleString('es-AR');

/**
 * "Correr el cierre mensual" (F26·6, D33): corre a mano el cierre de los
 * compromisos que el sistema hace solo el día 1, para cuando no corrió. Pide
 * confirmación porque puede suspender el mayoreo de un cliente, y al terminar
 * muestra el resumen. La página lo muestra solo con el permiso del cierre.
 */
export function MonthlyCloseButton() {
  const router = useRouter();
  const confirm = useConfirm();
  const [running, setRunning] = useState(false);
  const [summary, setSummary] = useState<MonthlyCloseSummaryDto | null>(null);

  const run = async () => {
    const ok = await confirm({
      title: `¿Correr el cierre de ${previousMonthLabel(new Date())}?`,
      description: (
        <div className="space-y-2">
          <p>
            Revisa los compromisos mensuales de los mayoristas activos. A quien no llegó a lo
            comprometido en una categoría <strong>le suspende el mayoreo</strong> de esa categoría:
            paga el precio público hasta que alguien lo reactive desde su ficha.
          </p>
          <p>
            El sistema lo corre solo el día 1 de cada mes a las 3. Si ese mes ya se cerró, no
            duplica nada, pero vuelve a suspender a quien se haya reactivado a mano sin llegar a lo
            comprometido.
          </p>
        </div>
      ),
      confirmLabel: 'Correr el cierre',
      variant: 'destructive',
    });
    if (!ok) return;
    setRunning(true);
    try {
      setSummary(
        await api<MonthlyCloseSummaryDto>('/customers/cron/monthly-close', { method: 'POST' }),
      );
      router.refresh();
    } catch (err) {
      handleApiError(err);
    } finally {
      setRunning(false);
    }
  };

  const suspended = summary?.actions.filter((a) => a.suspended) ?? [];
  const alreadySuspended = summary?.actions.filter((a) => !a.fulfilled && !a.suspended).length ?? 0;

  return (
    <>
      <Button variant="outline" onClick={run} disabled={running}>
        {running ? <Spinner size="sm" /> : <CalendarCheck className="h-4 w-4" />}
        Correr el cierre mensual
      </Button>
      <Dialog
        open={summary != null}
        onOpenChange={(o) => !o && setSummary(null)}
        title={summary ? `Cierre de ${monthLabel(new Date(summary.closedMonth))}` : ''}
        description="El mes quedó cerrado y arrancó el nuevo."
        footer={<Button onClick={() => setSummary(null)}>Listo</Button>}
      >
        {summary && (
          <div className="space-y-4 text-sm">
            <dl className="grid grid-cols-2 gap-3">
              <div className="rounded-md border p-3">
                <dt className="text-muted-foreground">Compromisos evaluados</dt>
                <dd className="text-2xl font-semibold tabular-nums">
                  {summary.evaluatedCommitments}
                </dd>
              </div>
              <div className="rounded-md border p-3">
                <dt className="text-muted-foreground">Suspendidos</dt>
                <dd className="text-2xl font-semibold tabular-nums">
                  {summary.suspendedCommitments}
                </dd>
              </div>
            </dl>

            {summary.evaluatedCommitments === 0 && (
              <p className="text-muted-foreground">
                Ningún mayorista activo tiene compromiso mensual: no había nada que revisar.
              </p>
            )}

            {suspended.length > 0 ? (
              <div className="space-y-2">
                <p className="font-medium">Quedaron con el mayoreo suspendido:</p>
                <ul className="space-y-1">
                  {suspended.map((a) => (
                    <li key={`${a.customerId}-${a.categoryId}`}>
                      <Link
                        href={`/clientes/${a.customerId}`}
                        className="font-medium underline-offset-4 hover:underline"
                      >
                        {a.customerName}
                      </Link>{' '}
                      <span className="text-muted-foreground">
                        · {a.categoryName}: {units(a.unitsSold)} de {units(a.committedQty)} unid.
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              summary.evaluatedCommitments > 0 && (
                <p className="text-muted-foreground">Nadie quedó suspendido en este cierre.</p>
              )
            )}

            {alreadySuspended > 0 && (
              <p className="text-muted-foreground">
                {alreadySuspended === 1
                  ? 'Un compromiso no se cumplió pero ya estaba suspendido: no se cuenta de nuevo.'
                  : `${alreadySuspended} compromisos no se cumplieron pero ya estaban suspendidos: no se cuentan de nuevo.`}
              </p>
            )}
          </div>
        )}
      </Dialog>
    </>
  );
}
