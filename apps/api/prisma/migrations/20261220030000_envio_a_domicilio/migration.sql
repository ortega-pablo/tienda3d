-- El envío a domicilio se prende con un switch propio, como el retiro (F28·1, D35).
-- Prendido y sin tarifa, el envío es "a coordinar"; apagado, la tienda solo
-- ofrece retiro.

-- Prendido de entrada: es lo que el sitio ofrecía hasta ahora, con la tarifa
-- cargada o, sin ella, a coordinar. Así ninguna tienda cambia al migrar.
ALTER TABLE "ecommerce_settings"
  ADD COLUMN "shippingEnabled" BOOLEAN NOT NULL DEFAULT true;

-- La vista suma la columna al final: es un cambio compatible del contrato v1.
-- CREATE OR REPLACE conserva los permisos del lector, y scripts/migrate.sh los
-- reaplica igual con prisma/grants-reader.sql.
CREATE OR REPLACE VIEW storefront_v1.store_settings WITH (security_barrier) AS
SELECT
  (s."shippingFlatRate" * 100)::int AS shipping_flat_rate_cents,
  (s."freeShippingFrom" * 100)::int AS free_shipping_from_cents,
  COALESCE(s."pickupEnabled", true) AS pickup_enabled,
  COALESCE(s."pickupInstructions", '') AS pickup_instructions,
  COALESCE(s."bankTransferEnabled", false) AS bank_transfer_enabled,
  COALESCE(s."bankTransferInstructions", '') AS bank_transfer_instructions,
  COALESCE(s."notificationEmail", '') AS notification_email,
  COALESCE(s."cashEnabled", false) AS cash_enabled,
  COALESCE(s."mercadoPagoEnabled", true) AS mercadopago_enabled,
  COALESCE(s."modoEnabled", false) AS modo_enabled,
  COALESCE(s."goCuotasEnabled", false) AS gocuotas_enabled,
  COALESCE(s."shippingEnabled", true) AS shipping_enabled
FROM (SELECT 1 AS id) one
LEFT JOIN public.ecommerce_settings s ON s.id = one.id;
