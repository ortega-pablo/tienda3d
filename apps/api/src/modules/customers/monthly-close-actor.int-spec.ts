import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { CustomerType } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { MONTHLY_CLOSE_PERMISSION } from '@/common/decorators/permissions.decorator';
import { HttpExceptionFilter } from '@/common/filters/http-exception.filter';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { PrismaService } from '@/common/prisma/prisma.service';
import { accessTokenWith, seedFixtures, truncateAll, type Fixtures } from '../../../test/harness';
import { CustomerCronService } from './customer-cron.service';

const PATH = '/customers/cron/monthly-close';
const ENTITY = 'CustomerCategoryCommitment';

interface MonthlyClose {
  alreadyClosed: boolean;
  suspendedCommitments: number;
}

interface AuditEntry {
  actorId: string | null;
  actorName: string | null;
  entityId: string;
  action: string;
}

/**
 * F26·9: la auditoría dice quién suspendió a un cliente. Las suspensiones del
 * cierre corrido desde el panel (el botón de Clientes, sin `asOf`) quedan con
 * quien lo corrió; las del cron del día 1 (`runScheduled`), sin usuario, como
 * un cambio del sistema. Se leen de la base y de `GET /audit`, que es lo que
 * muestra Administración › Auditoría.
 */
describe('[int] El cierre mensual corrido a mano dice quién lo corrió (F26·9)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let cron: CustomerCronService;
  let fx: Fixtures;
  let token: string;
  let userName: string;

  const panel = () => {
    const server = request(app.getHttpServer());
    return {
      post: (path: string) => server.post(path).set('Authorization', `Bearer ${token}`),
      get: (path: string) => server.get(path).set('Authorization', `Bearer ${token}`),
    };
  };

  /** El botón "Correr el cierre mensual" de Clientes. */
  const monthlyClose = async (): Promise<MonthlyClose> =>
    (await panel().post(PATH).expect(201)).body as MonthlyClose;

  /** Un mayorista con compromiso de 10 unidades por mes, que no compró nada: el cierre lo suspende. */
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
    return customer.categoryCommitments[0]!.id;
  };

  const suspensions = () =>
    prisma.auditLog.findMany({
      where: { entity: ENTITY, action: 'auto-suspend' },
      orderBy: { entityId: 'asc' },
    });

  /** Las suspensiones como las lista Auditoría. */
  const suspensionsOnScreen = async (): Promise<AuditEntry[]> =>
    ((await panel().get(`/audit?entity=${ENTITY}`).expect(200)).body as AuditEntry[]).filter(
      (e) => e.action === 'auto-suspend',
    );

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
    cron = app.get(CustomerCronService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await truncateAll(prisma);
    fx = await seedFixtures(prisma);
    token = await accessTokenWith(app, [MONTHLY_CLOSE_PERMISSION, 'audit:read'], fx.userId);
    ({ name: userName } = await prisma.user.findUniqueOrThrow({ where: { id: fx.userId } }));
  });

  it('el cierre corrido a mano deja sus suspensiones en la auditoría con el usuario que lo corrió', async () => {
    const missed = [await wholesaler('Regalería Sur'), await wholesaler('Kiosco Centro')].sort();

    expect(await monthlyClose()).toMatchObject({ alreadyClosed: false, suspendedCommitments: 2 });

    const audits = await suspensions();
    expect(audits.map((a) => a.entityId)).toEqual(missed);
    expect(audits.map((a) => a.actorId)).toEqual([fx.userId, fx.userId]);

    const onScreen = await suspensionsOnScreen();
    expect(onScreen).toHaveLength(2);
    expect(onScreen.map((e) => e.actorName)).toEqual([userName, userName]);
  });

  it('el cierre del cron deja sus suspensiones sin usuario', async () => {
    const missed = await wholesaler('Regalería Sur');

    await cron.runScheduled();

    expect(
      (await prisma.customerCategoryCommitment.findUniqueOrThrow({ where: { id: missed } }))
        .isWholesaleSuspended,
    ).toBe(true);
    const audits = await suspensions();
    expect(audits.map((a) => ({ entityId: a.entityId, actorId: a.actorId }))).toEqual([
      { entityId: missed, actorId: null },
    ]);
    expect((await suspensionsOnScreen()).map((e) => e.actorName)).toEqual([null]);
  });

  it('si el cron ya cerró el mes, correrlo a mano no suma suspensiones con el usuario', async () => {
    await wholesaler('Regalería Sur');

    await cron.runScheduled();
    expect(await monthlyClose()).toMatchObject({ alreadyClosed: true, suspendedCommitments: 0 });

    expect((await suspensions()).map((a) => a.actorId)).toEqual([null]);
  });

  it('si el mes se cerró a mano, el cron no cambia quién figura en la auditoría', async () => {
    await wholesaler('Regalería Sur');

    await monthlyClose();
    await cron.runScheduled();

    expect((await suspensions()).map((a) => a.actorId)).toEqual([fx.userId]);
  });
});
