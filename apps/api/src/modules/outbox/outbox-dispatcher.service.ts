import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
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

/**
 * Reintentos: de 2 s a 1 h, duplicando, durante 48 h (§5.5). Un primer intento
 * falla cuando el sitio no contesta (está apagado o reiniciándose): con 2 s, el
 * aviso llega a los pocos segundos de que vuelve. Si estuvo más tiempo sin
 * contestar, lo que se espera después de que vuelve no pasa de ese tiempo más
 * 2 s, y nunca de 1 h (F29·8).
 */
export const RETRY_FIRST_MS = 2_000;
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
 * Entrega los avisos pendientes al sitio (plan F11·3), firmados (F11·2) con la
 * hora en que sale cada uno (F29·11): cada 15 s, en orden, con backoff y el
 * último error guardado. El sitio deduplica por `X-TP-Event-Id`, así que
 * reintentar no duplica efectos. Un aviso nuevo
 * despierta el despacho enseguida (`soon`), para que un cambio del panel se vea
 * en la tienda en segundos (F11·6), y después de cada despacho el próximo
 * reintento queda programado para su hora, sin esperar el ciclo (F29·8). Cada
 * aviso lleva en `X-Request-Id` el id del request que lo originó, o el suyo si
 * nació de una tarea programada (F29·2).
 */
@Injectable()
export class OutboxDispatcher implements OnModuleDestroy {
  private readonly logger = new Logger(OutboxDispatcher.name);
  /** El despacho en curso, si hay uno: nunca corren dos a la vez. */
  private running: Promise<void> | null = null;
  /** Llegó un pedido de despacho mientras corría uno: se repite al terminar. */
  private again = false;
  private soonTimer: NodeJS.Timeout | null = null;
  /** Cuándo despierta `soonTimer` (ms Unix). */
  private soonAt = 0;
  private closed = false;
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

  /** Al cerrar la app no queda ningún despacho programado. */
  onModuleDestroy(): void {
    this.closed = true;
    if (this.soonTimer) clearTimeout(this.soonTimer);
    this.soonTimer = null;
  }

  private async run(): Promise<void> {
    try {
      await this.dispatchDue();
      await this.scheduleNext();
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
   * sale en el ciclo siguiente. Lo llama también `scheduleNext` para el próximo
   * reintento. Si ya había uno programado, queda el que despierta antes: un aviso
   * nuevo no espera al reintento de otro.
   */
  soon(delayMs = SOON_DELAY_MS): void {
    if (this.closed) return;
    const at = Date.now() + delayMs;
    if (this.soonTimer) {
      if (this.soonAt <= at) return;
      clearTimeout(this.soonTimer);
    }
    this.soonAt = at;
    this.soonTimer = setTimeout(() => {
      this.soonTimer = null;
      void this.tick();
    }, delayMs);
    this.soonTimer.unref();
  }

  /**
   * Programa el despacho para cuando vence el próximo reintento (F29·8): con el
   * ciclo de 15 s, un reintento a los 2 s salía hasta 15 s tarde. Si quedó algo
   * vencido (una tanda de más de 50, o un intento que tardó más que su espera),
   * sigue en un momento.
   */
  private async scheduleNext(): Promise<void> {
    if (!this.target.secret) return;
    const next = await this.prisma.outboxEvent.findFirst({
      where: { deliveredAt: null, failedAt: null },
      orderBy: { nextAttemptAt: 'asc' },
      select: { nextAttemptAt: true },
    });
    if (!next) return;
    const wait = next.nextAttemptAt.getTime() - Date.now();
    this.soon(Math.min(Math.max(wait, SOON_DELAY_MS), RETRY_MAX_MS));
  }

  /**
   * Entrega lo vencido a `now`, hasta 50 por tanda. `now` dice qué venció y desde
   * cuándo corre la espera de un reintento; la firma lleva la hora en que sale
   * cada aviso (`send`).
   */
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
      const error = await this.send(event);
      const attempts = event.attempts + 1;
      if (!error) {
        const deliveredAt = new Date();
        await this.prisma.outboxEvent.update({
          where: { id: event.id },
          data: { deliveredAt, attempts: { increment: 1 }, lastError: null },
        });
        if (attempts > 1) {
          const seconds = (deliveredAt.getTime() - event.createdAt.getTime()) / 1000;
          this.logger.log(
            `Aviso al sitio ${event.type} ${event.id}: entregado al intento ${attempts}, a los ${seconds.toFixed(1)} s de creado`,
          );
        }
        result.delivered++;
        continue;
      }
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
      // El motivo queda en el log: al entregarse, `lastError` se borra (F29·8).
      this.logger.warn(
        `Aviso al sitio ${event.type} ${event.id}: falló el intento ${attempts} (${error.slice(0, 200)}), ` +
          (givesUp
            ? 'no se reintenta más: pasaron 48 h'
            : `se reintenta en ${retryDelayMs(attempts) / 1000} s`),
      );
      if (givesUp) result.failed++;
      else result.retried++;
    }
    return result;
  }

  /**
   * Manda un aviso; devuelve el error o null si el sitio lo aceptó (2xx). Se
   * firma con la hora en que sale y no con la del comienzo de la tanda: con el
   * sitio lento, los últimos de una tanda de 50 salen minutos después, y el sitio
   * rechaza una firma a más de 5 min de su reloj (F29·11). El `X-Request-Id` no
   * entra en la firma, como `X-TP-Event-Id`: es para los logs y no cambia lo que
   * hace el aviso; el sitio lo valida antes de usarlo.
   */
  private async send(event: OutboxEvent): Promise<string | null> {
    const body = JSON.stringify({ event: event.type, ...(event.payload as object) });
    const timestamp = Math.floor(Date.now() / 1000);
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
