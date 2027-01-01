import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { CustomerSuspensionReason, CustomerType, PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { MONTHLY_CLOSE_PERMISSION } from '@/common/decorators/permissions.decorator';
import { HttpExceptionFilter } from '@/common/filters/http-exception.filter';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { PrismaService } from '@/common/prisma/prisma.service';
import { addBusinessMonths, startOfBusinessMonth } from '@/common/utils/date';
import { TEST_DATABASE_URL } from '../../../test/db-url';
import { accessTokenWith, seedFixtures, truncateAll, type Fixtures } from '../../../test/harness';

const MIGRATION = join(
  __dirname,
  '../../../prisma/migrations/20261220110000_meses_cerrados/migration.sql',
);
const PATH = '/customers/cron/monthly-close';

interface MonthlyClose {
  closedMonth: string;
  alreadyClosed: boolean;
  closedAt: string | null;
  evaluatedCommitments: number;
  suspendedCommitments: number;
  actions: Array<{ customerName: string; fulfilled: boolean; suspended: boolean }>;
}

/**
 * F26·7 (D49): el cierre mensual no vuelve a cerrar un mes cerrado. Se corre
 * como el botón de Clientes (sin `asOf`: cierra el mes anterior al de hoy) y se
 * reactiva como la ficha del cliente, con el permiso del cierre y `customer:write`.
 */
describe('[int] El cierre mensual no vuelve a cerrar un mes cerrado (F26·7)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let fx: Fixtures;
  let token: string;

  const panel = () => {
    const auth = (r: request.Test) => r.set('Authorization', `Bearer ${token}`);
    const server = () => request(app.getHttpServer());
    return {
      post: (path: string) => auth(server().post(path)),
      patch: (path: string, body: object) => auth(server().patch(path)).send(body),
    };
  };

  /** El botón "Correr el cierre mensual" de Clientes. */
  const monthlyClose = async (): Promise<MonthlyClose> =>
    (await panel().post(PATH).expect(201)).body as MonthlyClose;

  /** El mes que cierra el botón: el anterior al de hoy. */
  const closedMonth = () => addBusinessMonths(startOfBusinessMonth(new Date()), -1);

  /** Un mayorista con compromiso de 10 unidades por mes en la categoría. */
  const wholesaler = async (name: string) => {
    const customer = await prisma.customer.create({
      data: {
        name,
        type: CustomerType.WHOLESALE,
        categoryCommitments: {
          create: [{ categoryId: fx.categoryId, monthlyCommitmentQty: 10 }],
        },
      },
      include: { categoryCommitments: true },
    });
    return { id: customer.id, commitmentId: customer.categoryCommitments[0]!.id };
  };

  const commitment = (id: string) =>
    prisma.customerCategoryCommitment.findUniqueOrThrow({ where: { id } });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    // Igual que main.ts: la autenticación es un guard global.
    app.useGlobalGuards(new JwtAuthGuard(app.get(Reflector)));
    app.useGlobalFilters(new HttpExceptionFilter());
    // Un solo servidor en 127.0.0.1 para toda la suite: si supertest abre un
    // puerto al azar por pedido, en macOS puede caer en uno que otro proceso ya
    // escucha y el pedido le llega a ese (404).
    await app.listen(0, '127.0.0.1');
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await truncateAll(prisma);
    fx = await seedFixtures(prisma);
    token = await accessTokenWith(
      app,
      ['customer:read', 'customer:write', MONTHLY_CLOSE_PERMISSION],
      fx.userId,
    );
  });

  it('un compromiso suspendido por el cierre y reactivado a mano no vuelve a suspenderse al cerrar de nuevo el mismo mes', async () => {
    const missed = await wholesaler('Regalería Sur');

    // El primer cierre del mes suspende a quien no llegó.
    const first = await monthlyClose();
    expect(first).toMatchObject({
      closedMonth: closedMonth().toISOString(),
      alreadyClosed: false,
      evaluatedCommitments: 1,
      suspendedCommitments: 1,
    });
    expect(await commitment(missed.commitmentId)).toMatchObject({
      isWholesaleSuspended: true,
      suspensionReason: CustomerSuspensionReason.MONTHLY_COMMITMENT_MISSED,
    });

    // El admin lo reactiva desde la ficha.
    await panel()
      .patch(`/customers/${missed.id}/commitments/${missed.commitmentId}/suspension`, {
        suspend: false,
      })
      .expect(200);

    // Correr el cierre otra vez: el resumen dice que el mes ya estaba cerrado.
    const second = await monthlyClose();
    expect(second).toEqual(
      expect.objectContaining({
        closedMonth: first.closedMonth,
        alreadyClosed: true,
        closedAt: first.closedAt,
        evaluatedCommitments: 0,
        suspendedCommitments: 0,
        actions: [],
      }),
    );
    expect(first.closedAt).not.toBeNull();

    expect(await commitment(missed.commitmentId)).toMatchObject({
      isWholesaleSuspended: false,
      suspensionReason: null,
    });
    const audits = await prisma.auditLog.findMany({
      where: { entityId: missed.commitmentId },
      orderBy: { at: 'asc' },
    });
    expect(audits.map((a) => a.action)).toEqual(['auto-suspend', 'reactivate']);
  });

  it('el primer cierre del mes sigue suspendiendo a quien no llegó y no a quien llegó', async () => {
    const missed = await wholesaler('Regalería Sur');
    const fulfilled = await wholesaler('Librería Norte');
    await prisma.customerMonthlyVolume.create({
      data: {
        customerId: fulfilled.id,
        categoryId: fx.categoryId,
        monthStart: closedMonth(),
        unitsSold: 12,
        committedQty: 10,
      },
    });

    const summary = await monthlyClose();

    expect(summary).toMatchObject({
      alreadyClosed: false,
      evaluatedCommitments: 2,
      suspendedCommitments: 1,
    });
    expect(summary.actions.filter((a) => a.suspended).map((a) => a.customerName)).toEqual([
      'Regalería Sur',
    ]);
    expect((await commitment(missed.commitmentId)).isWholesaleSuspended).toBe(true);
    expect((await commitment(fulfilled.commitmentId)).isWholesaleSuspended).toBe(false);
    const marked = await prisma.monthlyClose.findUniqueOrThrow({
      where: { monthStart: closedMonth() },
    });
    expect(marked.closedAt?.toISOString()).toBe(summary.closedAt);
  });

  it('no cierra un mes que todavía no terminó', async () => {
    const missed = await wholesaler('Regalería Sur');
    // El 15 del mes que viene: cerraría el mes en curso.
    const nextMonth = addBusinessMonths(startOfBusinessMonth(new Date()), 1);
    const asOf = `${nextMonth.toISOString().slice(0, 7)}-15`;

    const res = await panel().post(`${PATH}?asOf=${asOf}`).expect(400);

    expect(res.body.message).toContain('todavía no empezó');
    expect(await prisma.monthlyClose.count()).toBe(0);
    expect((await commitment(missed.commitmentId)).isWholesaleSuspended).toBe(false);
  });

  it('la migración da por cerrados los meses con compromisos no cumplidos, sin la hora', async () => {
    const customer = await wholesaler('Regalería Sur');
    const volume = (month: number, unfulfilled: boolean) =>
      prisma.customerMonthlyVolume.create({
        data: {
          customerId: customer.id,
          categoryId: fx.categoryId,
          monthStart: new Date(Date.UTC(2026, month, 1)),
          unitsSold: unfulfilled ? 3 : 12,
          committedQty: 10,
          unfulfilled,
        },
      });
    await volume(8, false); // septiembre: llegó
    await volume(9, true); // octubre: no llegó, lo marcó el cierre
    await volume(10, false); // noviembre: la fila del mes nuevo

    // La base de antes de F26·7, sin la tabla, y la migración como `migrate deploy`.
    const owner = new PrismaClient({ datasources: { db: { url: TEST_DATABASE_URL } } });
    try {
      await owner.$executeRawUnsafe('DROP TABLE "monthly_closes"');
      const statements = readFileSync(MIGRATION, 'utf8')
        .split('\n')
        .filter((line) => !line.trim().startsWith('--'))
        .join('\n')
        .split(';')
        .map((s) => s.trim())
        .filter(Boolean);
      for (const statement of statements) await owner.$executeRawUnsafe(statement);
    } finally {
      await owner.$disconnect();
    }

    expect(await prisma.monthlyClose.findMany()).toEqual([
      { monthStart: new Date(Date.UTC(2026, 9, 1)), closedAt: null },
    ]);

    // Volver a cerrar octubre no suspende a nadie y dice que ya estaba cerrado, sin la hora.
    const october = (await panel().post(`${PATH}?asOf=2026-11-15`).expect(201))
      .body as MonthlyClose;
    expect(october).toMatchObject({ alreadyClosed: true, closedAt: null, evaluatedCommitments: 0 });
    expect((await commitment(customer.commitmentId)).isWholesaleSuspended).toBe(false);

    // Septiembre no quedó marcado: se evalúa, y como llegó, no se lo suspende.
    const september = (await panel().post(`${PATH}?asOf=2026-10-15`).expect(201))
      .body as MonthlyClose;
    expect(september).toMatchObject({
      alreadyClosed: false,
      evaluatedCommitments: 1,
      suspendedCommitments: 0,
    });
  });
});
