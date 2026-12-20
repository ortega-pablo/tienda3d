import { Inject, Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import type { OutboxEvent } from '@prisma/client';
import { signEvent } from '@/common/integration-auth/event-signature';
import { REQUEST_ID_HEADER } from '@/common/logging/request-id';
import { PrismaService } from '@/common/prisma/prisma.service';

/** Adónde y con qué secreto se entregan los avisos. Sin secreto, quedan pendientes. */
export interface OutboxTarget {
  url: string;
  secret: string | undefined;
}
export const OUTBOX_TARGET = Symbol('OUTBOX_TARGET');

/** Reintentos: de 30 s a 1 h, duplicando, durante 48 h (§5.5). */
export const RETRY_FIRST_MS = 30_000;
export const RETRY_MAX_MS = 60 * 60 * 1000;
export const GIVE_UP_AFTER_MS = 48 * 60 * 60 * 1000;
const BATCH = 50;
const TIMEOUT_MS = 10_000;
/** Un aviso recién escrito sale a este tiempo, sin esperar el próximo ciclo (F11·6). */
export const SOON_DELAY_MS = 300;

export function retryDelayMs(attempts: number): number {
  return Math.min(RETRY_FIRST_MS * 2 ** Math.max(0, attempts - 1), RETRY_MAX_MS);
}

/**
 * Entrega los avisos pendientes al sitio (plan F11·3), firmados (F11·2): cada
 * 15 s, en orden, con backoff y el último error guardado. El sitio deduplica por
 * `X-TP-Event-Id`, así que reintentar no duplica efectos. Un aviso nuevo
 * despierta el despacho enseguida (`soon`), para que un cambio del panel se vea
 * en la tienda en segundos (F11·6). Cada aviso lleva en `X-Request-Id` el id del
 * request que lo originó, o el suyo si nació de una tarea programada (F29·2).
 */
@Injectable()
export class OutboxDispatcher {
  private readonly logger = new Logger(OutboxDispatcher.name);
  /** El despacho en curso, si hay uno: nunca corren dos a la vez. */
  private running: Promise<void> | null = null;
  /** Llegó un pedido de despacho mientras corría uno: se repite al terminar. */
  private again = false;
  private soonTimer: NodeJS.Timeout | null = null;
  private warnedNoSecret = false;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(OUTBOX_TARGET) private readonly target: OutboxTarget,
  ) {}

  @Interval('outbox-dispatch', 15_000)
  async tick(): Promise<void> {
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = this.run();
    await this.running;
  }

  private async run(): Promise<void> {
    try {
      await this.dispatchDue();
    } catch (error) {
      this.logger.error({ err: error }, 'Falló el despacho de avisos al sitio');
    } finally {
      this.running = null;
      if (this.again) {
        this.again = false;
        void this.tick();
      }
    }
  }

  /**
   * Despacha ya y espera a que termine: el "Reintentar" de la alerta del panel
   * (F27·9). Si había un despacho en curso, espera a que termine y corre otro,
   * porque ese pudo haber leído la cola antes de que se reencolara el aviso.
   */
  async flush(): Promise<void> {
    while (this.running) await this.running;
    await this.tick();
  }

  /**
   * Despacha en un momento, sin esperar el ciclo. Lo llama `enqueue`, dentro de
   * la transacción del cambio: si al despertar todavía no se confirmó, el aviso
   * sale en el ciclo siguiente.
   */
  soon(delayMs = SOON_DELAY_MS): void {
    if (this.soonTimer) return;
    this.soonTimer = setTimeout(() => {
      this.soonTimer = null;
      void this.tick();
    }, delayMs);
    this.soonTimer.unref();
  }

  async dispatchDue(
    now = new Date(),
  ): Promise<{ delivered: number; retried: number; failed: number }> {
    const result = { delivered: 0, retried: 0, failed: 0 };
    if (!this.target.secret) {
      if (!this.warnedNoSecret) {
        this.logger.warn('Sin EVENTS_SECRET_T3D_TO_SF: los avisos al sitio quedan pendientes.');
        this.warnedNoSecret = true;
      }
      return result;
    }

    const due = await this.prisma.outboxEvent.findMany({
      where: { deliveredAt: null, failedAt: null, nextAttemptAt: { lte: now } },
      orderBy: { createdAt: 'asc' },
      take: BATCH,
    });
    for (const event of due) {
      const error = await this.send(event, now);
      if (!error) {
        await this.prisma.outboxEvent.update({
          where: { id: event.id },
          data: { deliveredAt: new Date(), attempts: { increment: 1 }, lastError: null },
        });
        result.delivered++;
        continue;
      }
      const attempts = event.attempts + 1;
      const givesUp = now.getTime() - event.createdAt.getTime() >= GIVE_UP_AFTER_MS;
      await this.prisma.outboxEvent.update({
        where: { id: event.id },
        data: {
          attempts,
          lastError: error.slice(0, 500),
          nextAttemptAt: new Date(now.getTime() + retryDelayMs(attempts)),
          ...(givesUp ? { failedAt: now } : {}),
        },
      });
      if (givesUp) result.failed++;
      else result.retried++;
    }
    if (result.retried || result.failed) {
      this.logger.warn(
        `Avisos al sitio: ${result.delivered} entregados, ${result.retried} a reintentar, ${result.failed} abandonados`,
      );
    }
    return result;
  }

  /**
   * Manda un aviso; devuelve el error o null si el sitio lo aceptó (2xx). El
   * `X-Request-Id` no entra en la firma, como `X-TP-Event-Id`: es para los logs y
   * no cambia lo que hace el aviso; el sitio lo valida antes de usarlo.
   */
  private async send(event: OutboxEvent, now: Date): Promise<string | null> {
    const body = JSON.stringify({ event: event.type, ...(event.payload as object) });
    const timestamp = Math.floor(now.getTime() / 1000);
    try {
      const res = await fetch(this.target.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-tp-event-id': event.id,
          [REQUEST_ID_HEADER]: event.requestId ?? event.id,
          'x-tp-timestamp': String(timestamp),
          'x-tp-signature': signEvent(this.target.secret!, timestamp, body),
        },
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      return res.ok ? null : `HTTP ${res.status}`;
    } catch (error) {
      const cause = (error as { cause?: { code?: string } }).cause?.code;
      return cause ?? (error instanceof Error ? error.message : String(error));
    }
  }
}
