import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { MaterialType, MaterialUnit } from '@prisma/client';
import {
  combineItemPreviews,
  type AdhocItemPayload,
  type QuoteItemPreviewDto,
} from '@tienda3d/shared';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { PrismaService } from '@/common/prisma/prisma.service';
import {
  accessTokenWith,
  listenForTests,
  seedFixtures,
  truncateAll,
  type Fixtures,
} from '../../../test/harness';

/**
 * F27·2: la cotización a medida y el cotizador de llaveros muestran antes de
 * guardar las advertencias del precio y las tandas. El formulario pide cada grupo
 * a `POST /quotes/preview-item` y junta las respuestas con `combineItemPreviews`;
 * acá se prueba ese camino por HTTP, con lo que el panel recibe de verdad.
 */
describe('[int] POST /quotes/preview-item: advertencias y tandas', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let token: string;
  let fx: Fixtures;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    // Igual que main.ts: la autenticación es un guard global.
    app.useGlobalGuards(new JwtAuthGuard(app.get(Reflector)));
    await listenForTests(app);
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await truncateAll(prisma);
    fx = await seedFixtures(prisma);
    token = await accessTokenWith(app, ['quote:create']);
  });

  const preview = async (quantity: number, payload: AdhocItemPayload) => {
    const res = await request(app.getHttpServer())
      .post('/quotes/preview-item')
      .set('Authorization', `Bearer ${token}`)
      .send({
        channelId: fx.channelId,
        item: { type: 'ADHOC', description: 'A medida', quantity, payload },
      })
      .expect(201);
    return res.body as QuoteItemPreviewDto;
  };

  const adhoc = (over: Partial<AdhocItemPayload> = {}): AdhocItemPayload => ({
    pieces: [{ name: 'Cuerpo', grams: 40, printMinutes: 60, filamentId: fx.filamentId }],
    materials: [],
    assemblyMinutes: 0,
    managementMinutes: 0,
    designMinutes: 0,
    ...over,
  });

  it('una cotización a medida con un filamento sin precio muestra la advertencia', async () => {
    const sinPrecio = await prisma.material.create({
      data: { name: 'PETG sin precio', type: MaterialType.FILAMENT, unit: MaterialUnit.KG },
    });
    const conAviso = await preview(
      2,
      adhoc({
        pieces: [{ name: 'Tapa', grams: 30, printMinutes: 45, filamentId: sinPrecio.id }],
      }),
    );
    const aviso = 'Filamento "PETG sin precio" no tiene precio vigente.';
    expect(conAviso.warnings).toEqual([aviso]);
    expect(combineItemPreviews([conAviso]).warnings).toEqual([aviso]);

    // Con dos grupos, el aviso del que lo tiene sigue a la vista.
    const sinAviso = await preview(1, adhoc());
    expect(sinAviso.warnings).toEqual([]);
    const total = combineItemPreviews([sinAviso, conAviso]);
    expect(total.warnings).toEqual([aviso]);
    expect(total.lineTotal).toBe(sinAviso.lineTotal + conAviso.lineTotal);
  });

  it('37 llaveros muestran 7 tandas de 5 y 2 sueltos', async () => {
    await prisma.keychainScaleTier.createMany({
      data: [
        { minQty: 1, maxQty: 4, markupPct: 80, sortOrder: 1 },
        { minQty: 5, maxQty: 24, markupPct: 50, sortOrder: 2 },
        { minQty: 25, maxQty: 49, markupPct: 45, sortOrder: 3 },
        { minQty: 50, maxQty: 99, markupPct: 40, sortOrder: 4 },
      ],
    });
    const lote = await preview(37, {
      pieces: [{ name: 'Placa', grams: 15, printMinutes: 75, filamentId: fx.filamentId }],
      individualPieces: [
        { name: 'Llavero', grams: 5, printMinutes: 35, filamentId: fx.filamentId },
      ],
      materials: [{ materialId: fx.materialId, quantity: 1 }],
      assemblyMinutes: 2,
      managementMinutes: 2,
      templateKind: 'KEYCHAIN',
    });

    const { keychain, lineTotal } = combineItemPreviews([lote]);
    expect(keychain).toMatchObject({ batchSize: 5, batches: 7, loose: 2, scaleLabel: '25-49' });
    expect(lineTotal).toBe(7 * keychain!.batchPrice! + 2 * keychain!.individualPrice);
  });
});
