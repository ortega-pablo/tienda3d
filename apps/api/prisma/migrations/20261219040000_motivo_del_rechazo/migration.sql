-- El motivo con que el taller rechaza una cotización (F28·10, D42): en un pedido de la tienda le llega al cliente.
ALTER TABLE "quotes" ADD COLUMN "rejectionNote" TEXT;
