-- El cierre mensual no vuelve a cerrar un mes cerrado (plan de unificación,
-- F26·7, decisión D49). Cada cierre guarda acá el mes que cerró, en la misma
-- transacción que sus suspensiones; si se corre otra vez sobre ese mes (el botón
-- de Clientes o el cron del día 1), no evalúa ni suspende a nadie, así no vuelve
-- a suspender a quien el admin reactivó a mano. La fila del mes nuevo en
-- customer_monthly_volumes no alcanza para saberlo: también la crean las ventas.

-- CreateTable
CREATE TABLE "monthly_closes" (
    "monthStart" TIMESTAMP(3) NOT NULL,
    "closedAt" TIMESTAMP(3),

    CONSTRAINT "monthly_closes_pkey" PRIMARY KEY ("monthStart")
);

-- Los meses que ya se cerraron antes de esta migración, hasta donde se sabe: los
-- que tienen un compromiso no cumplido, que solo marca el cierre. Quedan sin la
-- hora del cierre, que no se guardaba. Un mes cerrado en que todos llegaron a su
-- compromiso no deja rastro: si se lo vuelve a cerrar, se evalúa con sus ventas.
INSERT INTO "monthly_closes" ("monthStart")
SELECT DISTINCT "monthStart" FROM "customer_monthly_volumes" WHERE "unfulfilled" = true
ON CONFLICT ("monthStart") DO NOTHING;
