'use client';

import { useEffect, useLayoutEffect, useRef } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';

export type ConfirmVariant = 'default' | 'destructive';

export interface ConfirmOptions {
  title: string;
  description?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: ConfirmVariant;
}

interface ConfirmDialogProps extends ConfirmOptions {
  open: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Custom modal that replaces window.confirm(). Renders only when `open=true`.
 * The provider owns state and exposes a Promise-based API via useConfirm().
 * El foco se acomoda solo al abrir y al cerrar, como en `Dialog` (F27·15):
 * `onCancel` puede llegar nueva en cada render sin mover el foco (F27·16).
 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = 'Confirmar',
  cancelLabel = 'Cancelar',
  variant = 'default',
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const confirmBtnRef = useRef<HTMLButtonElement>(null);
  // La última `onCancel`, para el Escape. El efecto de abajo no depende de
  // ella: el proveedor pasa una nueva en cada render, y con el diálogo abierto
  // cada render lo volvía a correr y mandaba el foco al botón de confirmar.
  const onCancelRef = useRef(onCancel);
  useLayoutEffect(() => {
    onCancelRef.current = onCancel;
  });

  // Al abrir, el foco va al botón de confirmar; al cerrar, vuelve a lo que
  // estaba enfocado. Escape cancela.
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const t = setTimeout(() => confirmBtnRef.current?.focus(), 0);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancelRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      clearTimeout(t);
      window.removeEventListener('keydown', onKey);
      previous?.focus();
    };
  }, [open]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-title"
      className="fixed inset-0 z-[90] flex items-center justify-center bg-foreground/40 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div className="w-full max-w-md rounded-lg border bg-card shadow-lg">
        <div className="space-y-4 p-6">
          <div className="flex items-start gap-3">
            {variant === 'destructive' && (
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-destructive" />
            )}
            <div className="space-y-1.5">
              <h2 id="confirm-title" className="text-lg font-semibold">
                {title}
              </h2>
              {description && <div className="text-sm text-muted-foreground">{description}</div>}
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={onCancel}>
              {cancelLabel}
            </Button>
            <Button
              ref={confirmBtnRef}
              variant={variant === 'destructive' ? 'destructive' : 'default'}
              onClick={onConfirm}
            >
              {confirmLabel}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
