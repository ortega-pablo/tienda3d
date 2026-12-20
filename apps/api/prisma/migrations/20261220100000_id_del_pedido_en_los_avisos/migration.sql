-- F29·2: cada aviso al sitio guarda el x-request-id del request HTTP que lo
-- originó (el del panel o el de una llamada del sitio), y lo lleva en el
-- encabezado X-Request-Id: un pedido se sigue con el mismo id en los logs de
-- los dos sistemas. Los avisos de las tareas programadas y los de antes de esta
-- migración quedan en null y viajan con su propio id.

ALTER TABLE "outbox_events" ADD COLUMN "requestId" TEXT;
