import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type {
  OutboxDiscardResultDto,
  OutboxRetryResultDto,
  OutboxStatusDto,
} from '@tienda3d/shared';
import { currentRequestId } from '@/common/logging/request-id';
import { PrismaService } from '@/common/prisma/prisma.service';
import { OutboxDispatcher } from './outbox-dispatcher.service';

/** Un aviso pendiente hace más de esto se muestra como alerta en el panel. */
export const OUTBOX_ALERT_AFTER_MS = 60 * 60 * 1000;

/**
 * Lo más que espera "Reintentar" a que el sitio conteste (F27·9). Cada aviso
 * espera hasta 10 s: con el sitio colgado, el resto sigue en segundo plano y
 * el panel lo ve como pendiente.
 */
export const RETRY_WAIT_MS = 20_000;

/** Abandonado a las 48 h y sin resolver: ni reintentado ni descartado (F27·9). */
const ABANDONED = {
  deliveredAt: null,
  failedAt: { not: null },
  discardedAt: null,
} satisfies Prisma.OutboxEventWhereInput;

/**
 * Avisos del sistema al sitio (plan F11·3). `enqueue` va dentro de la
 * transacción del cambio: si el cambio no se confirma, el aviso tampoco existe.
 * Guarda el id del request HTTP que lo originó, que viaja con el aviso (F29·2).
 */
@Injectable()
export class OutboxService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly dispatcher: OutboxDispatcher,
  ) {}

  async enqueue(
    tx: Prisma.TransactionClient,
    type: string,
    payload: Prisma.InputJsonObject,
  ): Promise<void> {
    await tx.outboxEvent.create({ data: { type, payload, requestId: currentRequestId() } });
    this.dispatcher.soon();
  }

  /** Para la alerta del panel: qué está atrasado y por qué. */
  async status(now = new Date()): Promise<OutboxStatusDto> {
    const pending = { deliveredAt: null, failedAt: null };
    const stuckSince = new Date(now.getTime() - OUTBOX_ALERT_AFTER_MS);
    const [pendingCount, stuck, failed, oldest, lastFailure] = await Promise.all([
      this.prisma.outboxEvent.count({ where: pending }),
      this.prisma.outboxEvent.count({ where: { ...pending, createdAt: { lt: stuckSince } } }),
      this.prisma.outboxEvent.count({ where: ABANDONED }),
      this.prisma.outboxEvent.findFirst({
        where: pending,
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true },
      }),
      this.prisma.outboxEvent.findFirst({
        where: { deliveredAt: null, discardedAt: null, lastError: { not: null } },
        orderBy: { createdAt: 'desc' },
        select: { lastError: true },
      }),
    ]);
    return {
      pending: pendingCount,
      stuck,
      failed,
      oldestPendingAt: oldest?.createdAt.toISOString() ?? null,
      lastError: lastFailure?.lastError ?? null,
    };
  }

  /**
   * "Reintentar" de la alerta (F27·9): los abandonados vuelven a la cola y se
   * mandan en el momento, con el despachador de siempre (el sitio deduplica por
   * id). Como pasaron las 48 h, uno que el sitio vuelve a rechazar queda
   * abandonado otra vez, con el error nuevo: no arranca otra tanda de reintentos.
   */
  async retryAbandoned(): Promise<OutboxRetryResultDto> {
    const ids = (
      await this.prisma.outboxEvent.findMany({ where: ABANDONED, select: { id: true } })
    ).map((e) => e.id);
    if (ids.length === 0) {
      return { retried: 0, delivered: 0, failed: 0, pending: 0, lastError: null };
    }
    const { count } = await this.prisma.outboxEvent.updateMany({
      where: { ...ABANDONED, id: { in: ids } },
      data: { failedAt: null, nextAttemptAt: new Date() },
    });
    await this.waitAtMost(this.dispatcher.flush(), RETRY_WAIT_MS);

    // Los que alguien descartó mientras tanto no se reencolaron: no cuentan.
    const rows = await this.prisma.outboxEvent.findMany({
      where: { id: { in: ids }, discardedAt: null },
      select: { deliveredAt: true, failedAt: true, lastError: true },
      orderBy: { createdAt: 'desc' },
    });
    const failed = rows.filter((r) => !r.deliveredAt && r.failedAt);
    return {
      retried: count,
      delivered: rows.filter((r) => r.deliveredAt).length,
      failed: failed.length,
      pending: rows.filter((r) => !r.deliveredAt && !r.failedAt).length,
      lastError: failed[0]?.lastError ?? null,
    };
  }

  /**
   * "Descartar" de la alerta (F27·9): los abandonados dejan de contar y no se
   * mandan más. La fila queda, con cuándo y quién los descartó.
   */
  async discardAbandoned(actorId: string): Promise<OutboxDiscardResultDto> {
    const { count } = await this.prisma.outboxEvent.updateMany({
      where: ABANDONED,
      data: { discardedAt: new Date(), discardedById: actorId },
    });
    return { discarded: count };
  }

  private async waitAtMost(work: Promise<void>, ms: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
      timer.unref();
    });
    try {
      await Promise.race([work, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}
