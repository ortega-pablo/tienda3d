import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
  MaterialType,
  MaterialUnit,
  PrismaClient,
  StockMovementType,
  WebProductStatus,
} from '@prisma/client';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { HttpExceptionFilter } from '@/common/filters/http-exception.filter';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { PrismaService } from '@/common/prisma/prisma.service';
import { WebCategoriesService } from '@/modules/web-catalog/web-categories.service';
import { WebColorOptionsService } from '@/modules/web-catalog/web-color-options.service';
import {
  RECALC_TIMER,
  WebPriceRecalcService,
  type RecalcTimer,
} from '@/modules/web-catalog/web-price-recalc.service';
import { WebProductsService } from '@/modules/web-catalog/web-products.service';
import { WebPublicationService } from '@/modules/web-catalog/web-publication.service';
import { WebVariantsService } from '@/modules/web-catalog/web-variants.service';
import { TEST_DATABASE_URL } from '../../../test/db-url';
import { accessTokenWith, seedFixtures, truncateAll, type Fixtures } from '../../../test/harness';

interface FakeHandle {
  fn: () => void;
  cancelled: boolean;
}

interface MaterialRow {
  id: string;
  name: string;
  isActive: boolean;
  currentPrice?: unknown;
  children?: Array<{ id: string; color: string | null; isActive: boolean }>;
}

/**
 * F26·5: lo desactivado se reactiva con el `isActive` de la API. Un producto, un
 * insumo o un proveedor con historia no se borra, queda inactivo; reactivarlo
 * tiene que deshacer eso entero: el producto y el color vuelven a la tienda
 * (con el aviso al sitio), y el insumo, a los selectores (`activeOnly`).
 *
 * Quien reactiva tiene lo que el seed le da al operador (`*:write`, sin "Ver
 * costos y márgenes"); el de solo lectura recibe 403.
 */
describe('[int] Reactivar productos, insumos y proveedores (F26·5)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let owner: PrismaClient;
  let recalc: WebPriceRecalcService;
  let fx: Fixtures;
  let operator: string;
  let viewer: string;
  let p390: string;
  let pubId: string;
  let color: Record<string, string>;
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

  const as = (token: string) => {
    const auth = (r: request.Test) => r.set('Authorization', `Bearer ${token}`);
    const server = () => request(app.getHttpServer());
    return {
      get: (path: string) => auth(server().get(path)),
      patch: (path: string, body: object) => auth(server().patch(path)).send(body),
      delete: (path: string) => auth(server().delete(path)),
    };
  };

  /** Lo que el sitio puede vender: el miembro y el color de cada variante. */
  const enLaTienda = async (): Promise<string[]> => {
    const rows = await owner.$queryRaw<Array<{ member: string; color: string }>>`
      SELECT v.member_value_label AS member, o.value_label AS color
      FROM storefront_v1.variants v
      JOIN storefront_v1.variant_options o ON o.variant_id = v.id AND o.option_kind = 'color'`;
    return rows.map((r) => `${r.member} ${r.color}`).sort();
  };

  /** Los avisos `catalog.changed` que quedaron para el sitio. */
  const avisos = async () =>
    (await prisma.outboxEvent.findMany({ where: { type: 'catalog.changed' } })).map(
      (e) => e.payload,
    );

  /** Lo que ve un selector: los insumos activos, con sus colores activos. */
  const enLosSelectores = async (): Promise<string[]> => {
    const res = await as(operator).get('/materials?activeOnly=true').expect(200);
    return (res.body as MaterialRow[])
      .flatMap((m) => [m.name, ...(m.children ?? []).map((c) => `${m.name} · ${c.color}`)])
      .sort();
  };

  const conHistoria = (materialId: string) =>
    prisma.stockMovement.create({
      data: {
        materialId,
        type: StockMovementType.ADJUSTMENT,
        quantity: 1,
        createdById: fx.userId,
      },
    });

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
    owner = new PrismaClient({ datasources: { db: { url: TEST_DATABASE_URL } } });
  });

  afterAll(async () => {
    await owner.$disconnect();
    await app.close();
  });

  beforeEach(async () => {
    await truncateAll(prisma);
    fx = await seedFixtures(prisma);
    timers = [];

    color = {};
    for (const [nombre, hex] of [
      ['Negro', '#111111'],
      ['Blanco', '#ffffff'],
    ] as const) {
      color[nombre] = (
        await prisma.material.create({
          data: {
            name: `PLA ${nombre}`,
            color: nombre,
            colorHex: hex,
            type: MaterialType.FILAMENT,
            unit: MaterialUnit.KG,
            parentId: fx.filamentId,
          },
        })
      ).id;
    }
    p390 = (
      await prisma.product.create({
        data: {
          name: 'Trapecio 390',
          sku: 'PTK-TEST-000390',
          categoryId: fx.categoryId,
          pieces: {
            create: [
              { name: 'Pantalla', grams: 90, printMinutes: 150, defaultFilamentId: fx.filamentId },
            ],
          },
          channels: { create: [{ channelId: fx.channelId, isEnabled: true }] },
        },
      })
    ).id;

    // Una publicación a la venta: 2 tamaños × 2 colores (como storefront-views.int-spec.ts).
    pubId = (
      await app.get(WebProductsService).create(
        {
          name: 'Lámpara Trapecio',
          description: 'Lámpara de mesa.',
          optionLabel: 'Tamaño',
          members: [
            { productId: fx.productId, valueLabel: '280' },
            { productId: p390, valueLabel: '390' },
          ],
        },
        fx.userId,
      )
    ).id;
    await app.get(WebColorOptionsService).set(
      pubId,
      [
        {
          label: 'Color',
          filamentLineId: fx.filamentId,
          colorIds: [color.Negro!, color.Blanco!],
        },
      ],
      fx.userId,
    );
    await app.get(WebVariantsService).regenerate(pubId, fx.userId);
    await prisma.webImage.create({
      data: { webProductId: pubId, path: 'catalog/x.webp', width: 10, height: 10 },
    });
    const categories = app.get(WebCategoriesService);
    const lamparas = await categories.create({ name: 'Lámparas' }, fx.userId);
    await categories.setProductCategories(pubId, [lamparas.id], fx.userId);
    await app.get(WebPublicationService).publish(pubId, fx.userId);
    // Lo que avisó armar la publicación no cuenta.
    await prisma.outboxEvent.deleteMany();

    operator = await accessTokenWith(app, [
      'product:read',
      'product:write',
      'material:read',
      'material:write',
      'supplier:read',
      'supplier:write',
    ]);
    viewer = await accessTokenWith(app, ['product:read', 'material:read', 'supplier:read']);
  });

  describe('productos', () => {
    const estado = async (id: string) => {
      const res = await as(viewer).get('/products').expect(200);
      return (res.body as Array<{ id: string; isActive: boolean }>).find((p) => p.id === id)
        ?.isActive;
    };

    beforeEach(async () => {
      // Con una orden de producción, borrarlo lo archiva (no lo borra).
      await prisma.productionOrder.create({
        data: { code: 'OP-TEST-0001', productId: p390, quantity: 1, createdById: fx.userId },
      });
    });

    it('un producto archivado se reactiva y vuelve a la tienda, con el aviso al sitio', async () => {
      const antes = await prisma.product.findUniqueOrThrow({
        where: { id: p390 },
        include: { pieces: true, channels: true },
      });
      await as(operator).delete(`/products/${p390}`).expect(204);
      await avanzar();
      expect(await estado(p390)).toBe(false);
      expect(await enLaTienda()).toEqual(['280 Blanco', '280 Negro']);
      await prisma.outboxEvent.deleteMany();

      const res = await as(operator).patch(`/products/${p390}`, { isActive: true }).expect(200);
      expect(res.body).toMatchObject({ id: p390, isActive: true, name: 'Trapecio 390' });
      expect(await estado(p390)).toBe(true);

      // El sitio se entera con el recálculo, igual que cuando se archivó.
      expect(programados()).toHaveLength(1);
      await avanzar();
      expect(await avisos()).toEqual([{ scope: 'catalog', ids: [] }]);
      expect(await enLaTienda()).toEqual(['280 Blanco', '280 Negro', '390 Blanco', '390 Negro']);
      const pub = await prisma.webProduct.findUniqueOrThrow({ where: { id: pubId } });
      expect(pub.status).toBe(WebProductStatus.PUBLISHED);

      // La ficha no cambia: las mismas piezas (con su id) y los mismos canales.
      const despues = await prisma.product.findUniqueOrThrow({
        where: { id: p390 },
        include: { pieces: true, channels: true },
      });
      expect(despues.pieces).toEqual(antes.pieces);
      expect(despues.channels).toEqual(antes.channels);
    });

    it('reactivar pide product:write, y solo cambia el estado', async () => {
      await as(operator).delete(`/products/${p390}`).expect(204);

      await as(viewer).patch(`/products/${p390}`, { isActive: true }).expect(403);
      expect(await estado(p390)).toBe(false);

      // No es la edición de la ficha: con otros campos, 400 y nada cambia.
      await as(operator).patch(`/products/${p390}`, { isActive: true, name: 'Otro' }).expect(400);
      await as(operator).patch(`/products/${p390}`, {}).expect(400);
      expect(await estado(p390)).toBe(false);

      await as(operator).patch('/products/no-existe', { isActive: true }).expect(404);
    });
  });

  describe('insumos', () => {
    it('un color desactivado se reactiva y sus variantes vuelven a la tienda', async () => {
      await conHistoria(color.Blanco!);
      await as(operator).delete(`/materials/${color.Blanco}`).expect(204);
      expect(await enLaTienda()).toEqual(['280 Negro', '390 Negro']);
      expect(await enLosSelectores()).not.toContain('PLA test · Blanco');

      const res = await as(operator)
        .patch(`/materials/${color.Blanco}`, { isActive: true })
        .expect(200);
      expect(res.body).toMatchObject({ id: color.Blanco, isActive: true });

      expect(programados()).toHaveLength(1);
      await avanzar();
      expect(await avisos()).toEqual([{ scope: 'catalog', ids: [] }]);
      expect(await enLaTienda()).toEqual(['280 Blanco', '280 Negro', '390 Blanco', '390 Negro']);
      expect(await enLosSelectores()).toContain('PLA test · Blanco');
    });

    describe('un filamento con colores', () => {
      let petg: string;
      let rojo: string;

      beforeEach(async () => {
        petg = (
          await prisma.material.create({
            data: { name: 'PETG', type: MaterialType.FILAMENT, unit: MaterialUnit.KG },
          })
        ).id;
        const colorDePetg = async (nombre: string) => {
          const { id } = await prisma.material.create({
            data: {
              name: `PETG ${nombre}`,
              color: nombre,
              type: MaterialType.FILAMENT,
              unit: MaterialUnit.KG,
              parentId: petg,
            },
          });
          await conHistoria(id);
          return id;
        };
        rojo = await colorDePetg('Rojo');
        await colorDePetg('Azul');
        // Con historia, borrar el filamento lo desactiva junto con sus colores.
        await as(operator).delete(`/materials/${petg}`).expect(204);
        const res = await as(operator).get(`/materials/${petg}`).expect(200);
        expect(res.body).toMatchObject({
          isActive: false,
          children: [{ isActive: false }, { isActive: false }],
        });
        expect((await enLosSelectores()).filter((m) => m.startsWith('PETG'))).toEqual([]);
      });

      it('reactivar el filamento lo devuelve con sus colores', async () => {
        const res = await as(operator).patch(`/materials/${petg}`, { isActive: true }).expect(200);
        const body = res.body as MaterialRow;
        expect(body.isActive).toBe(true);
        expect(body.children?.map((c) => c.isActive)).toEqual([true, true]);
        expect((await enLosSelectores()).filter((m) => m.startsWith('PETG'))).toEqual([
          'PETG',
          'PETG · Azul',
          'PETG · Rojo',
        ]);
      });

      it('reactivar un color devuelve también su filamento, pero no los otros colores', async () => {
        await as(operator).patch(`/materials/${rojo}`, { isActive: true }).expect(200);
        const res = await as(operator).get(`/materials/${petg}`).expect(200);
        const body = res.body as MaterialRow;
        expect(body.isActive).toBe(true);
        expect(Object.fromEntries(body.children!.map((c) => [c.color, c.isActive]))).toEqual({
          Rojo: true,
          Azul: false,
        });
        expect((await enLosSelectores()).filter((m) => m.startsWith('PETG'))).toEqual([
          'PETG',
          'PETG · Rojo',
        ]);
      });
    });

    it('editar un filamento activo no reactiva sus colores inactivos', async () => {
      await conHistoria(color.Blanco!);
      await as(operator).delete(`/materials/${color.Blanco}`).expect(204);

      await as(operator).patch(`/materials/${fx.filamentId}`, { isActive: true }).expect(200);
      await as(operator).patch(`/materials/${fx.filamentId}`, { notes: 'Rollo nuevo' }).expect(200);
      const blanco = await prisma.material.findUniqueOrThrow({ where: { id: color.Blanco! } });
      expect(blanco.isActive).toBe(false);
    });

    it('un insumo con historia se reactiva y vuelve a los selectores, sin mostrar su costo', async () => {
      // La anilla está en la receta del producto: borrarla la desactiva.
      await as(operator).delete(`/materials/${fx.materialId}`).expect(204);
      expect(await enLosSelectores()).not.toContain('Anilla test');

      await as(viewer).patch(`/materials/${fx.materialId}`, { isActive: true }).expect(403);
      expect(await enLosSelectores()).not.toContain('Anilla test');

      const res = await as(operator)
        .patch(`/materials/${fx.materialId}`, { isActive: true })
        .expect(200);
      expect(res.body).toMatchObject({ id: fx.materialId, isActive: true });
      // Sin "Ver costos y márgenes" (F25·8), la respuesta sigue sin el precio.
      expect(res.body).not.toHaveProperty('currentPrice');
      expect(await enLosSelectores()).toContain('Anilla test');
    });
  });

  describe('proveedores', () => {
    it('un proveedor con precios se reactiva, con sus precios', async () => {
      const { id } = await prisma.supplier.findFirstOrThrow({ where: { name: 'Proveedor test' } });
      const listado = async () =>
        (
          (await as(viewer).get('/suppliers').expect(200)).body as Array<{
            id: string;
            isActive: boolean;
            materialCount: number;
          }>
        ).find((s) => s.id === id);

      await as(operator).delete(`/suppliers/${id}`).expect(204);
      expect(await listado()).toMatchObject({ isActive: false, materialCount: 2 });

      await as(viewer).patch(`/suppliers/${id}`, { isActive: true }).expect(403);
      expect(await listado()).toMatchObject({ isActive: false });

      const res = await as(operator).patch(`/suppliers/${id}`, { isActive: true }).expect(200);
      expect(res.body).toMatchObject({ id, isActive: true, name: 'Proveedor test' });
      expect(await listado()).toMatchObject({ isActive: true, materialCount: 2 });
    });
  });
});
