import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { MaterialType, MaterialUnit, Prisma, QuoteType } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { HttpExceptionFilter } from '@/common/filters/http-exception.filter';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { PrismaService } from '@/common/prisma/prisma.service';
import {
  RECALC_TIMER,
  WebPriceRecalcService,
  type RecalcTimer,
} from '@/modules/web-catalog/web-price-recalc.service';
import { accessTokenWith, seedFixtures, truncateAll, type Fixtures } from '../../../test/harness';

interface FakeHandle {
  fn: () => void;
  cancelled: boolean;
}

const prismaError = (code: string) =>
  new Prisma.PrismaClientKnownRequestError(`Error ${code}`, {
    code,
    clientVersion: Prisma.prismaVersion.client,
  });

/**
 * F27·14: borrar un insumo o un canal cambia lo que la tienda puede vender (un
 * color, un precio), así que programa el recálculo de precios, que le avisa al
 * sitio, como el resto de las escrituras que tocan precios (`@AffectsPrices`).
 * Y un borrado que falla dice por qué: solo "no existe" es 404 "inexistente";
 * antes cualquier error de la base salía así.
 */
describe('[int] Borrar un insumo o un canal avisa a la tienda y dice el motivo real (F27·14)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let recalc: WebPriceRecalcService;
  let fx: Fixtures;
  let token: string;
  let timers: FakeHandle[];

  const fakeTimer: RecalcTimer = {
    setTimeout: (fn) => {
      const handle = { fn, cancelled: false };
      timers.push(handle);
      return handle;
    },
    clearTimeout: (handle) => {
      (handle as FakeHandle).cancelled = true;
    },
  };
  const programados = () => timers.filter((t) => !t.cancelled);
  /** Pasa la espera del recálculo de precios y espera a que termine. */
  const avanzar = async () => {
    for (const t of programados()) {
      t.cancelled = true;
      t.fn();
    }
    await recalc.idle();
  };

  const remove = (path: string) =>
    request(app.getHttpServer()).delete(path).set('Authorization', `Bearer ${token}`);

  /** Los avisos `catalog.changed` que quedaron para el sitio. */
  const avisos = async () =>
    (await prisma.outboxEvent.findMany({ where: { type: 'catalog.changed' } })).map(
      (e) => e.payload,
    );

  /** Borra, corre el recálculo programado y devuelve lo que dijo la API y la causa. */
  const borrarYRecalcular = async (path: string) => {
    const res = await remove(path).expect(200);
    expect(programados()).toHaveLength(1);
    const run = jest.spyOn(recalc, 'recomputeAll');
    await avanzar();
    const calls = [...run.mock.calls];
    run.mockRestore();
    expect(calls).toHaveLength(1);
    return { outcome: (res.body as { outcome: string }).outcome, cause: calls[0] };
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(RECALC_TIMER)
      .useValue(fakeTimer)
      .compile();
    app = moduleRef.createNestApplication();
    // Igual que main.ts: la autenticación es un guard global.
    app.useGlobalGuards(new JwtAuthGuard(app.get(Reflector)));
    app.useGlobalFilters(new HttpExceptionFilter());
    // Un solo servidor en 127.0.0.1 para toda la suite: si supertest abre un
    // puerto al azar por pedido, en macOS puede caer en uno ocupado (404).
    await app.listen(0, '127.0.0.1');
    prisma = app.get(PrismaService);
    recalc = app.get(WebPriceRecalcService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    jest.restoreAllMocks();
    await truncateAll(prisma);
    fx = await seedFixtures(prisma);
    timers = [];
    token = await accessTokenWith(
      app,
      ['material:write', 'supplier:write', 'channel:write'],
      fx.userId,
    );
  });

  describe('el recálculo y el aviso a la tienda', () => {
    it('borrar un insumo lo programa, se elimine o se desactive', async () => {
      const caja = await prisma.material.create({
        data: { name: 'Caja', type: MaterialType.PACKAGING, unit: MaterialUnit.UNIT },
      });

      expect(await borrarYRecalcular(`/materials/${caja.id}`)).toEqual({
        outcome: 'deleted',
        cause: ['Insumo eliminado o desactivado', { wholeCatalog: true }],
      });
      // La anilla de las fixtures está en la receta del producto: se desactiva.
      expect(await borrarYRecalcular(`/materials/${fx.materialId}`)).toEqual({
        outcome: 'deactivated',
        cause: ['Insumo eliminado o desactivado', { wholeCatalog: true }],
      });

      // Cada recálculo le avisa al sitio que revise todo el catálogo.
      expect(await avisos()).toEqual([
        { scope: 'catalog', ids: [] },
        { scope: 'catalog', ids: [] },
      ]);
    });

    it('borrar un canal lo programa, se elimine o se desactive', async () => {
      const feria = await prisma.channel.create({ data: { name: 'Feria', slug: 'feria' } });
      const instagram = await prisma.channel.create({
        data: { name: 'Instagram', slug: 'instagram' },
      });
      await prisma.quote.create({
        data: {
          code: 'C-2026-0001',
          type: QuoteType.PRODUCT,
          customerName: 'Mostrador',
          channelId: instagram.id,
        },
      });

      expect(await borrarYRecalcular(`/channels/${feria.id}`)).toEqual({
        outcome: 'deleted',
        cause: ['Canal eliminado o desactivado', { wholeCatalog: true }],
      });
      expect(await borrarYRecalcular(`/channels/${instagram.id}`)).toEqual({
        outcome: 'deactivated',
        cause: ['Canal eliminado o desactivado', { wholeCatalog: true }],
      });
      expect(await avisos()).toEqual([
        { scope: 'catalog', ids: [] },
        { scope: 'catalog', ids: [] },
      ]);
    });

    it('un borrado que falla no programa nada', async () => {
      await remove('/materials/no-existe').expect(404);
      await remove('/channels/no-existe').expect(404);
      // Un filamento que usa un producto no se elimina.
      await remove(`/materials/${fx.filamentId}`).expect(400);

      expect(programados()).toHaveLength(0);
      expect(await avisos()).toEqual([]);
    });
  });

  describe('el motivo real', () => {
    it('un color que la tienda ofrece no se elimina: 409 con el motivo, no "inexistente"', async () => {
      // Sin movimientos ni recetas: lo único que lo frena es la publicación.
      const rojo = await prisma.material.create({
        data: {
          name: 'PLA Rojo',
          color: 'Rojo',
          type: MaterialType.FILAMENT,
          unit: MaterialUnit.KG,
          parentId: fx.filamentId,
        },
      });
      const lampara = await prisma.webProduct.create({
        data: { slug: 'lampara', name: 'Lámpara' },
      });
      await prisma.webColorOption.create({
        data: {
          webProductId: lampara.id,
          filamentLineId: fx.filamentId,
          values: { create: [{ materialId: rojo.id }] },
        },
      });

      // Desde F27·17 el 409 dice que lo ofrece la tienda (update-error-reason.int-spec.ts).
      const res = await remove(`/materials/${rojo.id}`).expect(409);
      expect(res.body).toMatchObject({
        code: 'CONFLICT',
        message: 'No se puede eliminar: la publicación «Lámpara» de la tienda ofrece este color.',
      });

      // Sigue ahí, activo, sin entrada de borrado ni recálculo.
      expect(await prisma.material.findUniqueOrThrow({ where: { id: rojo.id } })).toMatchObject({
        isActive: true,
      });
      expect(await prisma.auditLog.count({ where: { entityId: rojo.id } })).toBe(0);
      expect(programados()).toHaveLength(0);
    });

    it('si la base frena el borrado de un canal o un proveedor, no dice "inexistente"', async () => {
      const feria = await prisma.channel.create({ data: { name: 'Feria', slug: 'feria' } });
      const nuevo = await prisma.supplier.create({ data: { name: 'Proveedor nuevo' } });

      // Ningún FK frena hoy el borrado de un canal o de un proveedor sin
      // historia: se simula lo que diga la base.
      const canal = jest.spyOn(prisma.channel, 'delete');
      const proveedor = jest.spyOn(prisma.supplier, 'delete');

      canal.mockRejectedValueOnce(prismaError('P2003'));
      expect((await remove(`/channels/${feria.id}`).expect(409)).body).toMatchObject({
        message: 'Operación bloqueada por una referencia existente',
      });

      canal.mockRejectedValueOnce(new Error('se cortó la conexión'));
      expect((await remove(`/channels/${feria.id}`).expect(500)).body).toMatchObject({
        message: 'se cortó la conexión',
      });

      proveedor.mockRejectedValueOnce(new Error('se cortó la conexión'));
      expect((await remove(`/suppliers/${nuevo.id}`).expect(500)).body).toMatchObject({
        message: 'se cortó la conexión',
      });

      // Lo que sí es "no existe" (otro lo borró en el medio) sigue siendo 404.
      canal.mockRejectedValueOnce(prismaError('P2025'));
      expect((await remove(`/channels/${feria.id}`).expect(404)).body).toMatchObject({
        message: 'Canal inexistente',
      });
      proveedor.mockRejectedValueOnce(prismaError('P2025'));
      expect((await remove(`/suppliers/${nuevo.id}`).expect(404)).body).toMatchObject({
        message: 'Proveedor inexistente',
      });

      // Nada se borró ni quedó en la auditoría, y no se programó ningún recálculo.
      expect(await prisma.channel.count({ where: { id: feria.id } })).toBe(1);
      expect(await prisma.supplier.count({ where: { id: nuevo.id } })).toBe(1);
      expect(
        await prisma.auditLog.count({ where: { entity: { in: ['Channel', 'Supplier'] } } }),
      ).toBe(0);
      expect(programados()).toHaveLength(0);
    });
  });
});
