import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { CustomerSuspensionReason, CustomerType, type Prisma } from '@prisma/client';
import { PrismaService } from '@/common/prisma/prisma.service';
import { AR_TIMEZONE, addBusinessMonths, startOfBusinessMonth } from '@/common/utils/date';

export interface MonthlyCloseSummary {
  /** Mes que se cerró (primer día UTC). */
  closedMonth: string;
  /** Mes nuevo que arranca. */
  newMonth: string;
  /**
   * El mes ya estaba cerrado (F26·7, D49): esta corrida no evaluó ni suspendió
   * a nadie, y los contadores y el detalle van vacíos.
   */
  alreadyClosed: boolean;
  /**
   * Cuándo se cerró el mes: en esta corrida o, si ya estaba cerrado, en la
   * anterior. Null si se cerró antes de llevar el registro de los meses
   * cerrados (la migración `20261220110000_meses_cerrados` lo dedujo).
   */
  closedAt: string | null;
  /** Commitments evaluados: los de los mayoristas activos con monthlyCommitmentQty != null. */
  evaluatedCommitments: number;
  /** Commitments suspendidos por incumplimiento. */
  suspendedCommitments: number;
  /** Volúmenes nuevos creados (uno por commitment activo). */
  newVolumesCreated: number;
  /** Detalle de cada acción (para reporte / debug). */
  actions: Array<{
    customerId: string;
    customerName: string;
    categoryId: string;
    categoryName: string;
    unitsSold: number;
    committedQty: number;
    fulfilled: boolean;
    suspended: boolean;
  }>;
}

/**
 * Un cierre con muchos compromisos puede pasar los 5 s que Prisma le da por
 * defecto a una transacción interactiva.
 */
const CLOSE_TRANSACTION_TIMEOUT_MS = 30_000;

/**
 * Cron mensual: cierra el mes anterior y arranca el nuevo.
 *
 * Primero marca el mes como cerrado (`MonthlyClose`). Si ya lo estaba, no hace
 * nada más (F26·7, D49): volver a correr el cierre de un mes no re-suspende a
 * quien el admin reactivó a mano después del primer cierre. Si no, para cada
 * CustomerCategoryCommitment con monthlyCommitmentQty de un mayorista activo
 * (los de un cliente que dejó de ser mayorista no valen, F27·6):
 *   1. Lee el CustomerMonthlyVolume del mes recién cerrado.
 *   2. Si el cliente no llegó al compromiso:
 *      - Marca el row como unfulfilled.
 *      - Suspende el commitment (MONTHLY_COMMITMENT_MISSED), si no lo estaba.
 *      - Genera audit log: con quien corrió el cierre desde el panel o, si lo
 *        corrió el cron, sin usuario (el sistema, F26·9).
 *   3. Crea (si no existe) el row del nuevo mes con unitsSold=0 y
 *      committedQty=monthlyCommitmentQty.
 *
 * Todo va en una transacción: la marca del mes y las suspensiones quedan juntas
 * o no queda ninguna. Dos cierres del mismo mes a la vez (el cron y el botón)
 * no evalúan dos veces: el segundo espera a que el primero termine la marca y
 * encuentra el mes cerrado.
 */
@Injectable()
export class CustomerCronService {
  private readonly logger = new Logger(CustomerCronService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Cron del día 1 de cada mes a las 03:00 ART.
   * Si tu zona horaria del server difiere, configurar TZ via env.
   */
  @Cron('0 3 1 * *', { timeZone: AR_TIMEZONE })
  async runScheduled(): Promise<void> {
    this.logger.log('Iniciando cierre mensual programado');
    try {
      // Sin usuario: sus suspensiones quedan en la auditoría como del sistema.
      const summary = await this.runMonthlyClose(new Date(), null);
      if (summary.alreadyClosed) {
        this.logger.log(
          `El mes ${summary.closedMonth.slice(0, 7)} ya estaba cerrado: no se evaluó a nadie`,
        );
        return;
      }
      this.logger.log(
        `Cierre mensual completo: ${summary.suspendedCommitments} suspensiones, ${summary.newVolumesCreated} volúmenes nuevos`,
      );
    } catch (err) {
      this.logger.error('Falló el cierre mensual programado', err as Error);
    }
  }

  /**
   * Ejecuta el cierre tomando como "now" el `referenceDate` provisto.
   * Cierra el mes anterior al de la fecha y crea los volúmenes del actual.
   *
   * `actorId` es quien lo corre: el usuario del panel (`POST
   * customers/cron/monthly-close`) o null para el cron, y así quedan las
   * suspensiones en la auditoría (F26·9).
   */
  async runMonthlyClose(
    referenceDate: Date,
    actorId: string | null = null,
  ): Promise<MonthlyCloseSummary> {
    const newMonth = startOfBusinessMonth(referenceDate);
    const closedMonth = addBusinessMonths(newMonth, -1);

    const summary = await this.prisma.$transaction(
      async (tx) => {
        // `ON CONFLICT DO NOTHING`: si el mes ya estaba cerrado no inserta nada.
        // Si otro cierre lo está marcando en este momento, espera a que termine.
        const closedAt = new Date();
        const marked = await tx.monthlyClose.createMany({
          data: [{ monthStart: closedMonth, closedAt }],
          skipDuplicates: true,
        });
        if (marked.count === 0) return null;
        return this.closeMonth(tx, closedMonth, newMonth, closedAt, actorId);
      },
      { timeout: CLOSE_TRANSACTION_TIMEOUT_MS },
    );
    if (summary) return summary;

    const previous = await this.prisma.monthlyClose.findUniqueOrThrow({
      where: { monthStart: closedMonth },
    });
    return {
      closedMonth: closedMonth.toISOString(),
      newMonth: newMonth.toISOString(),
      alreadyClosed: true,
      closedAt: previous.closedAt?.toISOString() ?? null,
      evaluatedCommitments: 0,
      suspendedCommitments: 0,
      newVolumesCreated: 0,
      actions: [],
    };
  }

  /** Evalúa los compromisos del mes que se acaba de marcar como cerrado. */
  private async closeMonth(
    tx: Prisma.TransactionClient,
    closedMonth: Date,
    newMonth: Date,
    closedAt: Date,
    actorId: string | null,
  ): Promise<MonthlyCloseSummary> {
    const commitments = await tx.customerCategoryCommitment.findMany({
      where: {
        customer: { isActive: true, type: CustomerType.WHOLESALE },
        monthlyCommitmentQty: { not: null },
      },
      include: {
        customer: { select: { id: true, name: true } },
        category: { select: { id: true, name: true } },
      },
    });
    const closedVolumes = new Map(
      (await tx.customerMonthlyVolume.findMany({ where: { monthStart: closedMonth } })).map((v) => [
        `${v.customerId}:${v.categoryId}`,
        v,
      ]),
    );

    const summary: MonthlyCloseSummary = {
      closedMonth: closedMonth.toISOString(),
      newMonth: newMonth.toISOString(),
      alreadyClosed: false,
      closedAt: closedAt.toISOString(),
      evaluatedCommitments: commitments.length,
      suspendedCommitments: 0,
      newVolumesCreated: 0,
      actions: [],
    };

    for (const commitment of commitments) {
      const committedQty = commitment.monthlyCommitmentQty!;
      const closedVolume = closedVolumes.get(`${commitment.customerId}:${commitment.categoryId}`);
      const unitsSold = closedVolume ? Number(closedVolume.unitsSold) : 0;
      const fulfilled = unitsSold >= committedQty;

      // Si NO llegó: suspender (si ya estaba suspendido, no genera doble audit).
      let suspended = false;
      if (!fulfilled) {
        if (closedVolume) {
          await tx.customerMonthlyVolume.update({
            where: { id: closedVolume.id },
            data: { unfulfilled: true, committedQty },
          });
        } else {
          // Si no había row en absoluto, lo creamos vacío con unfulfilled=true
          // para que quede el registro histórico.
          await tx.customerMonthlyVolume.create({
            data: {
              customerId: commitment.customerId,
              categoryId: commitment.categoryId,
              monthStart: closedMonth,
              unitsSold: 0,
              committedQty,
              unfulfilled: true,
            },
          });
        }

        if (!commitment.isWholesaleSuspended) {
          await tx.customerCategoryCommitment.update({
            where: { id: commitment.id },
            data: {
              isWholesaleSuspended: true,
              suspensionReason: CustomerSuspensionReason.MONTHLY_COMMITMENT_MISSED,
              suspendedAt: closedAt,
            },
          });
          // En la transacción, no con AuditService (que va aparte y no falla):
          // una suspensión sin su auditoría no queda.
          await tx.auditLog.create({
            data: {
              actorId, // null: el cron (el sistema)
              entity: 'CustomerCategoryCommitment',
              entityId: commitment.id,
              action: 'auto-suspend',
              before: { isWholesaleSuspended: false },
              after: {
                isWholesaleSuspended: true,
                suspensionReason: 'MONTHLY_COMMITMENT_MISSED',
                unitsSold,
                committedQty,
                monthStart: closedMonth.toISOString(),
              },
            },
          });
          summary.suspendedCommitments += 1;
          suspended = true;
        }
      }

      summary.actions.push({
        customerId: commitment.customerId,
        customerName: commitment.customer.name,
        categoryId: commitment.categoryId,
        categoryName: commitment.category.name,
        unitsSold,
        committedQty,
        fulfilled,
        suspended,
      });
    }

    // El row del nuevo mes, si no existe ya (lo pudo crear una venta). Sin
    // try/catch del unique: en una transacción, el error la abortaría entera.
    const created = await tx.customerMonthlyVolume.createMany({
      data: commitments.map((c) => ({
        customerId: c.customerId,
        categoryId: c.categoryId,
        monthStart: newMonth,
        unitsSold: 0,
        committedQty: c.monthlyCommitmentQty!,
        unfulfilled: false,
      })),
      skipDuplicates: true,
    });
    summary.newVolumesCreated = created.count;

    return summary;
  }
}
