import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { MaterialType, MaterialUnit, Prisma } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { HttpExceptionFilter } from '@/common/filters/http-exception.filter';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { PrismaService } from '@/common/prisma/prisma.service';
import { RECALC_TIMER, type RecalcTimer } from '@/modules/web-catalog/web-price-recalc.service';
import { accessTokenWith, seedFixtures, truncateAll, type Fixtures } from '../../../test/harness';

const prismaError = (code: string, meta?: Record<string, unknown>) =>
  new Prisma.PrismaClientKnownRequestError(`Error ${code}`, {
    code,
    clientVersion: Prisma.prismaVersion.client,
    meta,
  });

/** El recálculo de precios que programa editar un insumo no corre en esta suite. */
const stoppedTimer: RecalcTimer = {
  setTimeout: () => ({}),
  clearTimeout: () => undefined,
};

/**
 * F27·17: editar un insumo o un proveedor que no se pudo guardar dice por qué.
 * Antes el `.catch` de la edición respondía 404 "… inexistente" ante cualquier
 * error de la base; ahora solo cuando el registro no existe (`notFoundIfMissing`,
 * como los borrados desde F27·14). Y borrar un color que ofrece una publicación
 * de la tienda dice eso, en lugar del 409 genérico de la base.
 */
describe('[int] Editar un insumo o un proveedor dice el motivo real del error (F27·17)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let fx: Fixtures;
  let token: string;

  const auth = (r: request.Test) => r.set('Authorization', `Bearer ${token}`);
  const patch = (path: string, body: object) =>
    auth(request(app.getHttpServer()).patch(path).send(body));
  const remove = (path: string) => auth(request(app.getHttpServer()).delete(path));

  /**
   * Otro lo borra en el medio: la lectura previa lo encuentra y, antes de que
   * se guarde la edición, desaparece de la base (el P2025 real de Prisma).
   */
  const deletedWhileEditing = (model: 'material' | 'supplier') => {
    const delegate = prisma[model] as unknown as {
      findUnique: (args: { where: { id: string } }) => Promise<{ id: string } | null>;
      delete: (args: { where: { id: string } }) => Promise<unknown>;
    };
    const realFind = delegate.findUnique.bind(delegate);
    jest
      .spyOn(delegate, 'findUnique')
      .mockImplementationOnce(async (args: { where: { id: string } }) => {
        const found = await realFind(args);
        if (found) await delegate.delete({ where: { id: found.id } });
        return found;
      });
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(RECALC_TIMER)
      .useValue(stoppedTimer)
      .compile();
    app = moduleRef.createNestApplication();
    // Igual que main.ts: la autenticación es un guard global.
    app.useGlobalGuards(new JwtAuthGuard(app.get(Reflector)));
    app.useGlobalFilters(new HttpExceptionFilter());
    // Un solo servidor en 127.0.0.1 para toda la suite: si supertest abre un
    // puerto al azar por pedido, en macOS puede caer en uno ocupado (404).
    await app.listen(0, '127.0.0.1');
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    jest.restoreAllMocks();
    await truncateAll(prisma);
    fx = await seedFixtures(prisma);
    token = await accessTokenWith(app, ['material:write', 'supplier:write'], fx.userId);
  });

  describe('editar un insumo', () => {
    it('con el nombre de un insumo de otro tipo se guarda: el nombre se repite solo dentro de un tipo (F27·19)', async () => {
      const res = await patch(`/materials/${fx.materialId}`, { name: 'PLA test' }).expect(200);
      expect(res.body).toMatchObject({ id: fx.materialId, name: 'PLA test' });
    });

    it('con un SKU que otro tomó mientras se editaba, 409 con el motivo y no "inexistente"', async () => {
      await prisma.material.update({ where: { id: fx.filamentId }, data: { sku: 'PLA-001' } });
      // La comprobación previa del SKU no lo ve (otro lo guardó justo después):
      // lo frena el índice único de la base.
      jest.spyOn(prisma.material, 'findFirst').mockResolvedValueOnce(null);

      const res = await patch(`/materials/${fx.materialId}`, { sku: 'PLA-001' }).expect(409);
      expect(res.body).toMatchObject({
        code: 'CONFLICT',
        message: 'Ya existe un registro con sku',
      });
      // Sin la carrera, la comprobación previa da su propio 409.
      expect(
        (await patch(`/materials/${fx.materialId}`, { sku: 'PLA-001' }).expect(409)).body,
      ).toMatchObject({ message: 'SKU ya registrado' });

      // No cambió ni quedó en la auditoría.
      expect(
        await prisma.material.findUniqueOrThrow({ where: { id: fx.materialId } }),
      ).toMatchObject({ name: 'Anilla test', sku: null });
      expect(await prisma.auditLog.count({ where: { entityId: fx.materialId } })).toBe(0);
    });

    it('si la base falla por otra razón, sale con su motivo', async () => {
      jest
        .spyOn(prisma, '$transaction')
        .mockRejectedValueOnce(new Error('se cortó la conexión') as never);
      expect(
        (await patch(`/materials/${fx.materialId}`, { name: 'Anilla dorada' }).expect(500)).body,
      ).toMatchObject({ message: 'se cortó la conexión' });
    });

    it('uno que no existe sigue dando 404, también si otro lo borró mientras se editaba', async () => {
      expect(
        (await patch('/materials/no-existe', { name: 'Caja' }).expect(404)).body,
      ).toMatchObject({ code: 'NOT_FOUND', message: 'Insumo inexistente' });

      const caja = await prisma.material.create({
        data: { name: 'Caja', type: MaterialType.PACKAGING, unit: MaterialUnit.UNIT },
      });
      deletedWhileEditing('material');
      expect(
        (await patch(`/materials/${caja.id}`, { name: 'Caja grande' }).expect(404)).body,
      ).toMatchObject({ code: 'NOT_FOUND', message: 'Insumo inexistente' });
      expect(await prisma.material.count({ where: { id: caja.id } })).toBe(0);
    });
  });

  describe('editar un proveedor', () => {
    it('con el nombre de otro no dice "inexistente": 409 con ese nombre (F27·19)', async () => {
      const otro = await prisma.supplier.create({ data: { name: 'Filamentos Sur' } });
      const res = await patch(`/suppliers/${otro.id}`, { name: 'Proveedor test' }).expect(409);
      expect(res.body).toMatchObject({
        code: 'CONFLICT',
        message: 'Ya existe un proveedor llamado «Proveedor test».',
      });
    });

    it('si la base frena la edición, no dice "inexistente": sale con su motivo', async () => {
      const otro = await prisma.supplier.create({ data: { name: 'Filamentos Sur' } });
      // Se simula lo que diga la base: un índice único que la frena con un nombre
      // que nadie más usa (el del nombre repetido, F27·19, nombra al otro).
      const update = jest.spyOn(prisma.supplier, 'update');

      update.mockRejectedValueOnce(prismaError('P2002', { target: ['name'] }));
      expect(
        (await patch(`/suppliers/${otro.id}`, { name: 'Filamentos Norte' }).expect(409)).body,
      ).toMatchObject({ code: 'CONFLICT', message: 'Ya existe un registro con name' });

      update.mockRejectedValueOnce(new Error('se cortó la conexión'));
      expect(
        (await patch(`/suppliers/${otro.id}`, { phone: '4444-5555' }).expect(500)).body,
      ).toMatchObject({ message: 'se cortó la conexión' });

      // Lo que sí es "no existe" sigue siendo 404.
      update.mockRejectedValueOnce(prismaError('P2025'));
      expect(
        (await patch(`/suppliers/${otro.id}`, { phone: '4444-5555' }).expect(404)).body,
      ).toMatchObject({ message: 'Proveedor inexistente' });

      expect(await prisma.supplier.findUniqueOrThrow({ where: { id: otro.id } })).toMatchObject({
        name: 'Filamentos Sur',
        phone: null,
      });
      expect(await prisma.auditLog.count({ where: { entityId: otro.id } })).toBe(0);
    });

    it('uno que no existe sigue dando 404, también si otro lo borró mientras se editaba', async () => {
      expect(
        (await patch('/suppliers/no-existe', { name: 'Nadie' }).expect(404)).body,
      ).toMatchObject({ code: 'NOT_FOUND', message: 'Proveedor inexistente' });

      const nuevo = await prisma.supplier.create({ data: { name: 'Proveedor nuevo' } });
      deletedWhileEditing('supplier');
      expect(
        (await patch(`/suppliers/${nuevo.id}`, { name: 'Proveedor renombrado' }).expect(404)).body,
      ).toMatchObject({ code: 'NOT_FOUND', message: 'Proveedor inexistente' });
      expect(await prisma.supplier.count({ where: { id: nuevo.id } })).toBe(0);
    });
  });

  describe('borrar un color que ofrece la tienda', () => {
    /** Un color del filamento de las fixtures, sin movimientos ni recetas. */
    const color = (name: string, parentId = fx.filamentId) =>
      prisma.material.create({
        data: {
          name,
          color: name.split(' ').pop(),
          type: MaterialType.FILAMENT,
          unit: MaterialUnit.KG,
          parentId,
        },
      });
    const publication = (name: string) =>
      prisma.webProduct.create({ data: { slug: name.toLowerCase(), name } });
    const offer = (
      webProductId: string,
      filamentLineId: string,
      materialIds: string[],
      isActive = true,
    ) =>
      prisma.webColorOption.create({
        data: {
          webProductId,
          filamentLineId,
          isActive,
          values: { create: materialIds.map((materialId) => ({ materialId })) },
        },
      });

    it('responde 409 y dice qué publicación lo ofrece', async () => {
      const rojo = await color('PLA Rojo');
      await offer((await publication('Lámpara')).id, fx.filamentId, [rojo.id]);

      expect((await remove(`/materials/${rojo.id}`).expect(409)).body).toMatchObject({
        code: 'CONFLICT',
        message: 'No se puede eliminar: la publicación «Lámpara» de la tienda ofrece este color.',
      });
      expect(await prisma.material.findUniqueOrThrow({ where: { id: rojo.id } })).toMatchObject({
        isActive: true,
      });
      expect(await prisma.auditLog.count({ where: { entityId: rojo.id } })).toBe(0);
    });

    it('con varias publicaciones, las nombra', async () => {
      const rojo = await color('PLA Rojo');
      for (const name of ['Velador', 'Lámpara', 'Maceta', 'Organizador']) {
        await offer((await publication(name)).id, fx.filamentId, [rojo.id]);
      }
      expect((await remove(`/materials/${rojo.id}`).expect(409)).body).toMatchObject({
        message:
          'No se puede eliminar: 4 publicaciones de la tienda ofrecen este color (Lámpara, Maceta, Organizador y 1 más).',
      });
    });

    it('un filamento cuyos colores ofrece la tienda tampoco: lo dice', async () => {
      const petg = await prisma.material.create({
        data: { name: 'PETG', type: MaterialType.FILAMENT, unit: MaterialUnit.KG },
      });
      const azul = await color('PETG Azul', petg.id);
      await offer((await publication('Velador')).id, petg.id, [azul.id]);

      expect((await remove(`/materials/${petg.id}`).expect(409)).body).toMatchObject({
        code: 'CONFLICT',
        message: 'No se puede eliminar: la publicación «Velador» de la tienda ofrece sus colores.',
      });
      expect(await prisma.material.count({ where: { id: { in: [petg.id, azul.id] } } })).toBe(2);
    });

    it('lo demás sigue igual: una opción inactiva lo frena con el 409 genérico, y sin la tienda se elimina', async () => {
      // Una opción que salió de la publicación queda inactiva con sus variantes:
      // el color ya no se ofrece, pero la base todavía lo frena.
      const verde = await color('PLA Verde');
      await offer((await publication('Maceta')).id, fx.filamentId, [verde.id], false);
      expect((await remove(`/materials/${verde.id}`).expect(409)).body).toMatchObject({
        code: 'CONFLICT',
        message: 'Operación bloqueada por una referencia existente',
      });

      const negro = await color('PLA Negro');
      expect((await remove(`/materials/${negro.id}`).expect(200)).body).toEqual({
        outcome: 'deleted',
      });
    });

    it('uno con movimientos que ofrece la tienda se sigue desactivando', async () => {
      const blanco = await color('PLA Blanco');
      await prisma.stockMovement.create({
        data: { materialId: blanco.id, type: 'ADJUSTMENT', quantity: 1, createdById: fx.userId },
      });
      await offer((await publication('Lámpara')).id, fx.filamentId, [blanco.id]);

      expect((await remove(`/materials/${blanco.id}`).expect(200)).body).toEqual({
        outcome: 'deactivated',
      });
    });
  });
});
