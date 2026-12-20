-- F27·9: un aviso al sitio abandonado (48 h sin entregarse) se puede descartar
-- desde el panel. No se borra: queda la fila, con cuándo y quién lo descartó, y
-- deja de contar en la alerta.

ALTER TABLE "outbox_events" ADD COLUMN "discardedAt" TIMESTAMP(3),
ADD COLUMN "discardedById" TEXT;

ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_discardedById_fkey" FOREIGN KEY ("discardedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
