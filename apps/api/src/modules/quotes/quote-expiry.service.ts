import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { QuoteStatus } from '@prisma/client';
import { PrismaService } from '@/common/prisma/prisma.service';
import { AR_TIMEZONE, startOfTodayInArgentina } from '@/common/utils/date';
import { QuotesService } from './quotes.service';

/**
 * Las cotizaciones enviadas vencen solas (F27·7, D40): cada día, apenas empieza
 * en Argentina, pasan a "Vencida" las enviadas cuyo "Válida hasta" fue ayer o
 * antes. Cada una sigue el camino de vencerla a mano, así que un pedido de la
 * tienda le avisa al sitio.
 */
@Injectable()
export class QuoteExpiryService {
  private readonly logger = new Logger(QuoteExpiryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly quotes: QuotesService,
  ) {}

  @Cron('5 0 * * *', { timeZone: AR_TIMEZONE })
  async runScheduled(): Promise<void> {
    const expired = await this.expireDue(new Date());
    if (expired) this.logger.log(`Cotizaciones vencidas solas: ${expired}`);
  }

  /** Vence lo que corresponde a `now`; devuelve cuántas venció. */
  async expireDue(now: Date): Promise<number> {
    const due = await this.prisma.quote.findMany({
      where: { status: QuoteStatus.SENT, validUntil: { lt: startOfTodayInArgentina(now) } },
      select: { id: true, code: true },
      orderBy: { validUntil: 'asc' },
    });
    let expired = 0;
    for (const quote of due) {
      try {
        if (await this.quotes.expireIfDue(quote.id, now)) expired++;
      } catch (err) {
        // Una que falla no frena a las demás: mañana se vuelve a intentar.
        this.logger.error(`No se pudo vencer la cotización ${quote.code}`, err as Error);
      }
    }
    return expired;
  }
}
