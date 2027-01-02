import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { MaterialType, MaterialUnit } from '@prisma/client';
import type { RemovalResultDto } from '@tienda3d/shared';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { HttpExceptionFilter } from '@/common/filters/http-exception.filter';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { PrismaService } from '@/common/prisma/prisma.service';
import { WebColorOptionsService } from '@/modules/web-catalog/web-color-options.service';
import { RECALC_TIMER, type RecalcTimer } from '@/modules/web-catalog/web-price-recalc.service';
import { WebProductsService } from '@/modules/web-catalog/web-products.service';
import {
  accessTokenWith,
  listenForTests,
  seedFixtures,
  truncateAll,
  type Fixtures,
} from '../../../test/harness';

/** El recálculo de precios que programa borrar un insumo no corre en esta suite. */
const stoppedTimer: RecalcTimer = {
  setTimeout: () => ({}),
  clearTimeout: () => undefined,
};

/**
 * F27·20 (D65): un color que ninguna publicación ofrece pero que quedó en
 * variantes de la tienda (el color salió de su opción, o la opción salió de la
 * publicación) cuenta como historia: borrarlo lo desactiva, como a uno con
 * movimientos de stock. Antes la base lo frenaba y respondía el 409 genérico
 * "Operación bloqueada por una referencia existente". Uno que una publicación
 * ofrece sigue con el 409 de F27·17, y uno sin ningún uso se elimina. Se prueba
 * por HTTP, como lo usa el panel.
 */
describe('[int] Borrar un color que quedó en variantes viejas lo desactiva (F27·20)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let colorOptions: WebColorOptionsService;
  let fx: Fixtures;
  let token: string;
  let lamparaId: string;
  let memberId: string;

  const remove = (path: string) =>
    request(app.getHttpServer()).delete(path).set('Authorization', `Bearer ${token}`);
  /** Borra y devuelve lo que la API dice que pasó. */
  const outcomeOf = async (id: string): Promise<RemovalResultDto> =>
    (await remove(`/materials/${id}`).expect(200)).body as RemovalResultDto;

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
  /** La opción de color de la Lámpara, con esos colores, como la guarda el panel. */
  const offerInLampara = async (colorIds: string[], id?: string) => {
    const pub = await colorOptions.set(
      lamparaId,
      [{ id, label: 'Color', filamentLineId: fx.filamentId, colorIds }],
      fx.userId,
    );
    return pub.colorOptions.find((o) => o.isActive)!.id;
  };
  /** Una variante de la Lámpara en ese color. */
  const variantIn = (optionId: string, materialId: string, n: number) =>
    prisma.webVariant.create({
      data: {
        webProductId: lamparaId,
        memberId,
        sku: `PTK-TEST-000001-V0${n}`,
        selectionKey: `color=${materialId}`,
        selections: { create: [{ colorOptionId: optionId, materialId }] },
      },
    });
  const auditOf = (entityId: string) =>
    prisma.auditLog.findMany({
      where: { entity: 'Material', entityId },
      select: { action: true, before: true, after: true },
    });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(RECALC_TIMER)
      .useValue(stoppedTimer)
      .compile();
    app = moduleRef.createNestApplication();
    // Igual que main.ts: la autenticación es un guard global.
    app.useGlobalGuards(new JwtAuthGuard(app.get(Reflector)));
    app.useGlobalFilters(new HttpExceptionFilter());
    await listenForTests(app);
    prisma = app.get(PrismaService);
    colorOptions = app.get(WebColorOptionsService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await truncateAll(prisma);
    fx = await seedFixtures(prisma);
    token = await accessTokenWith(app, ['material:write'], fx.userId);
    // La Lámpara vende el producto de las fixtures, que se imprime en PLA.
    const lampara = await app.get(WebProductsService).create(
      {
        name: 'Lámpara',
        optionLabel: 'Tamaño',
        members: [{ productId: fx.productId, valueLabel: '' }],
      },
      fx.userId,
    );
    lamparaId = lampara.id;
    memberId = lampara.members[0]!.id;
  });

  it('uno que salió de su opción y quedó en sus variantes se desactiva, y las variantes siguen', async () => {
    const rojo = await color('PLA Rojo');
    const negro = await color('PLA Negro');
    const opcion = await offerInLampara([rojo.id, negro.id]);
    const deRojo = await variantIn(opcion, rojo.id, 1);
    await variantIn(opcion, negro.id, 2);
    // El Rojo sale de la opción: su variante deja de venderse y la Lámpara ya
    // no lo ofrece, pero la variante sigue ahí, con el color.
    await offerInLampara([negro.id], opcion);

    expect(await outcomeOf(rojo.id)).toEqual({ outcome: 'deactivated' });

    expect(await prisma.material.findUniqueOrThrow({ where: { id: rojo.id } })).toMatchObject({
      isActive: false,
    });
    // El filamento no cambia, y la variante vieja conserva su color.
    expect(await prisma.material.findUniqueOrThrow({ where: { id: fx.filamentId } })).toMatchObject(
      { isActive: true },
    );
    expect(
      await prisma.webVariant.findUniqueOrThrow({
        where: { id: deRojo.id },
        select: { isActive: true, selections: { select: { materialId: true } } },
      }),
    ).toEqual({ isActive: false, selections: [{ materialId: rojo.id }] });
    expect(await auditOf(rojo.id)).toEqual([
      {
        action: 'deactivate',
        before: { name: 'PLA Rojo', isActive: true },
        after: { name: 'PLA Rojo', isActive: false },
      },
    ]);
  });

  it('uno de una opción que salió de la publicación también se desactiva', async () => {
    const verde = await color('PLA Verde');
    const opcion = await offerInLampara([verde.id]);
    await variantIn(opcion, verde.id, 1);
    // Sin la opción: como tiene variantes, queda inactiva con sus colores y sus variantes.
    const sinOpciones = await colorOptions.set(lamparaId, [], fx.userId);
    expect(sinOpciones.colorOptions.map((o) => o.isActive)).toEqual([false]);

    expect(await outcomeOf(verde.id)).toEqual({ outcome: 'deactivated' });
    expect(await prisma.material.findUniqueOrThrow({ where: { id: verde.id } })).toMatchObject({
      isActive: false,
    });
  });

  it('uno que ofrece una publicación sigue dando el 409 de F27·17, aunque otra ya no lo ofrezca', async () => {
    const rojo = await color('PLA Rojo');
    const negro = await color('PLA Negro');
    const opcion = await offerInLampara([rojo.id, negro.id]);
    await variantIn(opcion, rojo.id, 1);
    await offerInLampara([negro.id], opcion);
    // El Velador todavía lo ofrece.
    const velador = await prisma.webProduct.create({ data: { slug: 'velador', name: 'Velador' } });
    await prisma.webColorOption.create({
      data: {
        webProductId: velador.id,
        filamentLineId: fx.filamentId,
        values: { create: [{ materialId: rojo.id }] },
      },
    });

    expect((await remove(`/materials/${rojo.id}`).expect(409)).body).toMatchObject({
      code: 'CONFLICT',
      message: 'No se puede eliminar: la publicación «Velador» de la tienda ofrece este color.',
    });
    // El Negro lo ofrece la Lámpara, con su variante.
    expect((await remove(`/materials/${negro.id}`).expect(409)).body).toMatchObject({
      message: 'No se puede eliminar: la publicación «Lámpara» de la tienda ofrece este color.',
    });

    // Los dos siguen activos y sin entrada en la auditoría.
    expect(
      await prisma.material.findMany({
        where: { id: { in: [rojo.id, negro.id] } },
        select: { isActive: true },
      }),
    ).toEqual([{ isActive: true }, { isActive: true }]);
    expect(await prisma.auditLog.count({ where: { entity: 'Material' } })).toBe(0);
  });

  it('uno sin ningún uso se elimina', async () => {
    const rojo = await color('PLA Rojo');
    const azul = await color('PLA Azul');
    // La Lámpara ofrece otro color de la misma línea, con su variante.
    const opcion = await offerInLampara([rojo.id]);
    await variantIn(opcion, rojo.id, 1);

    expect(await outcomeOf(azul.id)).toEqual({ outcome: 'deleted' });
    expect(await prisma.material.findUnique({ where: { id: azul.id } })).toBeNull();
    expect(await auditOf(azul.id)).toEqual([
      expect.objectContaining({ action: 'delete', after: null }),
    ]);
  });

  it('un filamento cuyos colores quedaron en una opción que salió de la publicación se desactiva con ellos', async () => {
    const petg = await prisma.material.create({
      data: { name: 'PETG', type: MaterialType.FILAMENT, unit: MaterialUnit.KG },
    });
    const azul = await color('PETG Azul', petg.id);
    const blanco = await color('PETG Blanco', petg.id);
    const maceta = await prisma.webProduct.create({ data: { slug: 'maceta', name: 'Maceta' } });
    await prisma.webColorOption.create({
      data: {
        webProductId: maceta.id,
        filamentLineId: petg.id,
        isActive: false,
        values: { create: [{ materialId: azul.id }] },
      },
    });

    expect(await outcomeOf(petg.id)).toEqual({ outcome: 'deactivated' });
    expect(
      await prisma.material.findMany({
        where: { id: { in: [petg.id, azul.id, blanco.id] } },
        select: { name: true, isActive: true },
        orderBy: { name: 'asc' },
      }),
    ).toEqual([
      { name: 'PETG', isActive: false },
      { name: 'PETG Azul', isActive: false },
      { name: 'PETG Blanco', isActive: false },
    ]);
    expect(await auditOf(petg.id)).toEqual([
      {
        action: 'deactivate',
        before: { name: 'PETG', isActive: true },
        after: { name: 'PETG', isActive: false, colors: ['PETG Azul', 'PETG Blanco'] },
      },
    ]);
  });
});
