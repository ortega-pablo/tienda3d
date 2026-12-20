'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import type { WebOrderDetailDto, WebOrderFulfillmentChangeInput } from '@tienda3d/shared';
import { api } from '@/lib/api-client';
import { handleApiError } from '@/lib/handle-error';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { parseAmount } from '@/lib/format';
import { formatCents, METHOD_LABEL } from '../order-labels';

type Step = WebOrderDetailDto['actions']['fulfillment'][number];

const STEP: Record<Step, { label: string; toast: string }> = {
  PREPARING: { label: 'Empezar a preparar', toast: 'El pedido está en preparación.' },
  READY_FOR_PICKUP: { label: 'Listo para retirar', toast: 'El pedido está listo para retirar.' },
  SHIPPED: { label: 'Marcar enviado', toast: 'El pedido está enviado.' },
  DELIVERED: { label: 'Marcar entregado', toast: 'El pedido está entregado.' },
};

/** Monto en pesos escrito a mano → centavos (null si no se entiende). */
function toCents(text: string): number | null {
  const amount = parseAmount(text);
  return amount != null && Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) : null;
}

/**
 * Las acciones que la API habilita para este pedido (§5.6); nada más. Los cobros
 * piden el permiso de pagos (`canPayments`, F22·3).
 */
export function OrderActions({
  order,
  canPayments,
}: {
  order: WebOrderDetailDto;
  canPayments: boolean;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [shipping, setShipping] = useState(false);
  const [trackingCode, setTrackingCode] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState('');
  const [paying, setPaying] = useState<'transfer' | 'cash' | null>(null);
  const [amount, setAmount] = useState('');
  const [operation, setOperation] = useState('');
  const [credited, setCredited] = useState(false);
  const [refunding, setRefunding] = useState(false);
  const [refundAmount, setRefundAmount] = useState('');
  const [refundReason, setRefundReason] = useState('');
  const [resolving, setResolving] = useState(false);
  const [resolution, setResolution] = useState('');
  const [resolutionNote, setResolutionNote] = useState('');
  const { actions } = order;
  const confirmTransfer = canPayments && actions.confirmTransfer;
  const confirmCash = canPayments && actions.confirmCash;
  const extendPayment = canPayments && actions.extendPayment;
  const refund = canPayments && actions.refund;
  const amountCents = toCents(amount);
  // En blanco, todo lo que queda: un monto escrito tiene que entenderse.
  const refundCents = refundAmount.trim() ? toCents(refundAmount) : undefined;
  const closePaying = () => {
    setPaying(null);
    setAmount('');
    setOperation('');
    setCredited(false);
  };
  const closeRefund = () => {
    setRefunding(false);
    setRefundAmount('');
    setRefundReason('');
  };

  const run = async (path: string, body: object, done: string) => {
    setPending(true);
    try {
      await api(`/web-orders/${order.id}/${path}`, { method: 'POST', body });
      toast.success(done);
      setShipping(false);
      setCancelling(false);
      setResolving(false);
      setResolution('');
      setResolutionNote('');
      closePaying();
      closeRefund();
      router.refresh();
    } catch (err) {
      handleApiError(err);
    } finally {
      setPending(false);
    }
  };

  const move = (status: Step) => {
    if (status === 'SHIPPED') return setShipping(true);
    const body: WebOrderFulfillmentChangeInput = { status };
    return run('fulfillment', body, STEP[status].toast);
  };

  if (
    !confirmTransfer &&
    !confirmCash &&
    !extendPayment &&
    !refund &&
    actions.fulfillment.length === 0 &&
    !actions.cancel &&
    !actions.resolveWithdrawal
  ) {
    return null;
  }

  return (
    <div className="flex flex-wrap justify-end gap-2">
      {confirmTransfer && (
        <Button onClick={() => setPaying('transfer')} disabled={pending}>
          Confirmar transferencia
        </Button>
      )}
      {confirmCash && (
        <Button onClick={() => setPaying('cash')} disabled={pending}>
          Cobrado en efectivo
        </Button>
      )}
      {extendPayment && (
        <Button
          variant="outline"
          onClick={() => run('extend-payment', {}, 'El cliente tiene 48 h más para pagar.')}
          disabled={pending}
        >
          Dar 48 h más para pagar
        </Button>
      )}
      {actions.fulfillment.map((status, i) => (
        <Button
          key={status}
          variant={i === 0 && !confirmTransfer && !confirmCash ? 'default' : 'outline'}
          onClick={() => move(status)}
          disabled={pending}
        >
          {pending && <Spinner size="sm" />}
          {status === 'PREPARING' && order.fulfillmentStatus !== 'RECEIVED'
            ? 'Volver a preparación'
            : STEP[status].label}
        </Button>
      ))}
      {refund && (
        <Button variant="outline" onClick={() => setRefunding(true)} disabled={pending}>
          Reembolsar
        </Button>
      )}
      {actions.cancel && (
        <Button variant="outline" onClick={() => setCancelling(true)} disabled={pending}>
          Cancelar pedido
        </Button>
      )}
      {actions.resolveWithdrawal && (
        <Button variant="outline" onClick={() => setResolving(true)} disabled={pending}>
          Cerrar arrepentimiento
        </Button>
      )}

      <Dialog
        open={resolving}
        onOpenChange={(open) => {
          setResolving(open);
          if (!open) {
            setResolution('');
            setResolutionNote('');
          }
        }}
        title="Cerrar el arrepentimiento"
        description="Para cuando el dinero se devolvió a mano o el cliente cambió de idea. El pedido deja de estar frenado y al cliente le llega un mail."
        footer={
          <>
            <Button variant="outline" onClick={() => setResolving(false)} disabled={pending}>
              Volver
            </Button>
            <Button
              onClick={() =>
                run(
                  'withdrawal/resolve',
                  {
                    reason: resolution.trim(),
                    ...(resolutionNote.trim() && { note: resolutionNote.trim() }),
                  },
                  'Arrepentimiento cerrado. Le avisamos al cliente.',
                )
              }
              disabled={pending || resolution.trim().length < 3}
            >
              Cerrar arrepentimiento
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="ped-resolucion">Cómo se resolvió (queda en el panel)</Label>
            <Textarea
              id="ped-resolucion"
              value={resolution}
              onChange={(e) => setResolution(e.target.value)}
              maxLength={500}
              rows={3}
              placeholder="Por ejemplo: se le devolvió el efectivo en el taller."
            />
          </div>
          {/* La nota le llega al cliente por mail y en la página del pedido (F28·6, D38). */}
          <div className="space-y-1.5">
            <Label htmlFor="ped-resolucion-nota">Nota para el cliente (opcional)</Label>
            <Textarea
              id="ped-resolucion-nota"
              value={resolutionNote}
              onChange={(e) => setResolutionNote(e.target.value)}
              maxLength={1000}
              rows={3}
              placeholder="Por ejemplo: te devolvimos el dinero por transferencia el lunes."
            />
          </div>
        </div>
      </Dialog>

      <Dialog
        open={paying !== null}
        onOpenChange={(open) => !open && closePaying()}
        title={paying === 'cash' ? 'Cobrar en efectivo' : 'Confirmar la transferencia'}
        description={
          paying === 'cash'
            ? `Pedí el documento: el pedido se entrega a ${order.customer.name}${order.customer.document ? ` (DNI o CUIT ${order.customer.document})` : ''}.`
            : 'Confirmá solo si la ves acreditada en el homebanking: un comprobante no prueba nada.'
        }
        footer={
          <>
            <Button variant="outline" onClick={closePaying} disabled={pending}>
              Volver
            </Button>
            <Button
              onClick={() =>
                paying === 'cash'
                  ? run('confirm-cash', { amountCents }, 'Cobro en efectivo registrado.')
                  : run(
                      'confirm-transfer',
                      { amountCents, operationNumber: operation.trim() },
                      'Transferencia confirmada.',
                    )
              }
              disabled={
                pending ||
                amountCents === null ||
                (paying === 'transfer' && (operation.trim().length < 3 || !credited))
              }
            >
              {pending && <Spinner size="sm" />}
              {paying === 'cash' ? 'Registrar el cobro' : 'Confirmar pago'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <p className="text-sm">
            Total del pedido: <span className="font-medium">{formatCents(order.totalCents)}</span>
          </p>
          <div className="space-y-1.5">
            <Label htmlFor="ped-monto">
              {paying === 'cash' ? 'Monto cobrado ($)' : 'Monto acreditado ($)'}
            </Label>
            <Input
              id="ped-monto"
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="Lo que recibiste, sin copiar el total"
            />
          </div>
          {paying === 'transfer' && (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="ped-operacion">Número de operación del banco</Label>
                <Input
                  id="ped-operacion"
                  value={operation}
                  onChange={(e) => setOperation(e.target.value)}
                  maxLength={60}
                />
              </div>
              <Checkbox
                id="ped-acreditada"
                checked={credited}
                onChange={(e) => setCredited(e.target.checked)}
                label="La vi acreditada en la cuenta del negocio"
              />
            </>
          )}
        </div>
      </Dialog>

      <Dialog
        open={refunding}
        onOpenChange={(open) => !open && closeRefund()}
        title="Reembolsar el pago"
        description={`La plata vuelve por ${METHOD_LABEL[order.paymentMethod]}, y al cliente le llega un mail. No se puede deshacer.`}
        footer={
          <>
            <Button variant="outline" onClick={closeRefund} disabled={pending}>
              Volver
            </Button>
            <Button
              variant="destructive"
              onClick={() =>
                run(
                  'refund',
                  { amountCents: refundCents, reason: refundReason.trim() },
                  'Reembolso hecho. El estado se actualiza en unos segundos.',
                )
              }
              disabled={pending || refundCents === null || refundReason.trim().length < 3}
            >
              {pending && <Spinner size="sm" />}
              Reembolsar
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <p className="text-sm">
            Total del pedido: <span className="font-medium">{formatCents(order.totalCents)}</span>
            {order.refundedCents > 0 && <> · ya devuelto: {formatCents(order.refundedCents)}</>}
          </p>
          <div className="space-y-1.5">
            <Label htmlFor="ped-reembolso">Monto a devolver ($)</Label>
            <Input
              id="ped-reembolso"
              inputMode="decimal"
              value={refundAmount}
              onChange={(e) => setRefundAmount(e.target.value)}
              placeholder="En blanco, todo lo que queda"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ped-reembolso-motivo">Motivo</Label>
            <Textarea
              id="ped-reembolso-motivo"
              value={refundReason}
              onChange={(e) => setRefundReason(e.target.value)}
              maxLength={500}
              rows={3}
              placeholder="Por ejemplo: faltó una pieza."
            />
          </div>
        </div>
      </Dialog>

      <Dialog
        open={shipping}
        onOpenChange={setShipping}
        title="Marcar enviado"
        description="El cliente ve el código de seguimiento en su compra."
        footer={
          <>
            <Button variant="outline" onClick={() => setShipping(false)} disabled={pending}>
              Volver
            </Button>
            <Button
              onClick={() =>
                run(
                  'fulfillment',
                  { status: 'SHIPPED', trackingCode: trackingCode.trim() || undefined },
                  STEP.SHIPPED.toast,
                )
              }
              disabled={pending}
            >
              Marcar enviado
            </Button>
          </>
        }
      >
        <div className="space-y-1.5">
          <Label htmlFor="ped-seguimiento">Código de seguimiento (opcional)</Label>
          <Input
            id="ped-seguimiento"
            value={trackingCode}
            onChange={(e) => setTrackingCode(e.target.value)}
            maxLength={120}
          />
        </div>
      </Dialog>

      <Dialog
        open={cancelling}
        onOpenChange={(open) => {
          setCancelling(open);
          if (!open) setReason('');
        }}
        title="Cancelar el pedido"
        description={
          order.paymentStatus === 'APPROVED'
            ? 'Lo reservado vuelve al stock. El pedido ya está pagado: el reembolso se hace aparte, con Reembolsar o a mano.'
            : 'Lo reservado vuelve al stock.'
        }
        footer={
          <>
            <Button variant="outline" onClick={() => setCancelling(false)} disabled={pending}>
              Volver
            </Button>
            <Button
              variant="destructive"
              onClick={() => run('cancel', { reason: reason.trim() }, 'Pedido cancelado.')}
              disabled={pending || reason.trim().length < 3}
            >
              Cancelar pedido
            </Button>
          </>
        }
      >
        <div className="space-y-1.5">
          <Label htmlFor="ped-motivo">Motivo</Label>
          <Textarea
            id="ped-motivo"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={500}
            rows={3}
            placeholder="Por ejemplo: no llegó la transferencia."
          />
        </div>
      </Dialog>
    </div>
  );
}
