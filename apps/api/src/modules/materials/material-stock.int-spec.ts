import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ProductionStatus, StockMovementType } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { HttpExceptionFilter } from '@/common/filters/http-exception.filter';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { PrismaService } from '@/common/prisma/prisma.service';
import { ProductionsService } from '../productions/productions.service';
import { accessTokenWith, seedFixtures, truncateAll, type Fixtures } from '../../../test/harness';
import { STOCK_NOT_EDITABLE } from './materials.controller';
import { INITIAL_STOCK_NOTE } from './materials.service';

interface MovementBody {
  type: StockMovementType;
  quantity: number;
  notes: string | null;
  productionCode: string | null;
  createdById: string;
}

/**
 * F27·3: el stock de un insumo cambia solo con un movimiento, y con su signo.
 * Un ajuste que resta queda negativo en el historial (antes se guardaba
 * `Math.abs(delta)` y se veía "+"), editar el insumo no toca el stock (antes
 * "Editar insumo" lo pisaba, también si un consumo pasó con el formulario
 * abierto) y el stock inicial de un insumo nuevo entra como su primer
 * movimiento. Se prueba por HTTP, como lo usa el panel.
 */
describe('[int] El stock de un insumo cambia solo con un movimiento, y con su signo (F27·3)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let fx: Fixtures;
  let token: string;

  const server = () => request(app.getHttpServer());
  const auth = (r: request.Test, t = token) => r.set('Authorization', `Bearer ${t}`);

  const stockOf = async (id: string) =>
    Number((await prisma.material.findUniqueOrThrow({ where: { id } })).currentStock);
  const history = async (id: string): Promise<MovementBody[]> =>
    (await auth(server().get(`/stock-movements?materialId=${id}`)).expect(200)).body;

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
    // Los permisos del operador sobre insumos y stock, y el CSV de movimientos.
    token = await accessTokenWith(
      app,
      ['material:read', 'material:write', 'stock:read', 'stock:write'],
      fx.userId,
    );
  });

  describe('el ajuste guarda el signo', () => {
    it('un ajuste que resta queda negativo en el historial, y uno que suma, positivo', async () => {
      // La anilla arranca con 100 unidades.
      const restado = (
        await auth(
          server()
            .post(`/materials/${fx.materialId}/stock-adjust`)
            .send({ delta: -3, notes: 'Conteo' }),
        ).expect(201)
      ).body;
      expect(restado.currentStock).toBe(97);
      await auth(
        server()
          .post(`/materials/${fx.materialId}/stock-adjust`)
          .send({ delta: 5, notes: 'Compra' }),
      ).expect(201);

      expect(await stockOf(fx.materialId)).toBe(102);
      const movimientos = await history(fx.materialId);
      expect(movimientos).toHaveLength(2);
      expect(movimientos.find((m) => m.notes === 'Conteo')).toMatchObject({
        type: 'ADJUSTMENT',
        quantity: -3,
      });
      expect(movimientos.find((m) => m.notes === 'Compra')).toMatchObject({
        type: 'ADJUSTMENT',
        quantity: 5,
      });
    });

    it('el CSV de movimientos trae la cantidad con su signo, también la de un consumo', async () => {
      await auth(
        server()
          .post(`/materials/${fx.materialId}/stock-adjust`)
          .send({ delta: -3, notes: 'Rotas' }),
      ).expect(201);
      // Una orden de 3 productos consume 2 anillas por producto, sin merma.
      const productions = app.get(ProductionsService);
      const order = await productions.create({ productId: fx.productId, quantity: 3 }, fx.userId);
      await productions.setStatus(order.id, ProductionStatus.DONE, fx.userId);
      expect(await stockOf(fx.materialId)).toBe(91);

      // El consumo se guarda en positivo y resta por su tipo: el historial lo trae así.
      const consumo = (await history(fx.materialId)).find((m) => m.type === 'OUT');
      expect(consumo).toMatchObject({ quantity: 6, productionCode: order.code });

      const csv = (
        await auth(server().get(`/reports/stock-movements.csv?materialId=${fx.materialId}`)).expect(
          200,
        )
      ).text;
      const filas = csv.split('\n').slice(1);
      expect(filas).toHaveLength(2);
      expect(filas).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/,OUT,-6\.000,UNIT,/),
          expect.stringMatching(/,ADJUSTMENT,-3\.000,UNIT,,Rotas,/),
        ]),
      );
    });
  });

  describe('editar un insumo no cambia su stock', () => {
    it('lo que manda "Editar insumo" no toca el stock, aunque haya pasado un consumo con el formulario abierto', async () => {
      // El formulario se abre con el stock de ese momento: 100.
      const abierto = (await auth(server().get(`/materials/${fx.materialId}`)).expect(200)).body;
      expect(abierto.currentStock).toBe(100);
      // Mientras tanto, alguien descuenta 10.
      await auth(
        server()
          .post(`/materials/${fx.materialId}/stock-adjust`)
          .send({ delta: -10, notes: 'Consumo' }),
      ).expect(201);

      // El panel guarda el formulario sin el stock.
      const guardado = (
        await auth(
          server().patch(`/materials/${fx.materialId}`).send({
            name: 'Anilla 25 mm',
            sku: null,
            type: 'HARDWARE',
            unit: 'UNIT',
            brand: null,
            color: null,
            colorHex: null,
            densityGCm3: null,
            wastePct: 0,
            minStock: 20,
            lowStockAlert: true,
            notes: 'Bolsa de 100',
          }),
        ).expect(200)
      ).body;
      expect(guardado).toMatchObject({ name: 'Anilla 25 mm', minStock: 20, currentStock: 90 });
      expect(await stockOf(fx.materialId)).toBe(90);
      expect(await prisma.stockMovement.count({ where: { materialId: fx.materialId } })).toBe(1);
    });

    it('si el pedido trae el stock, responde 400 y no cambia nada', async () => {
      const res = await auth(
        server().patch(`/materials/${fx.materialId}`).send({ name: 'Otra', currentStock: 50 }),
      ).expect(400);
      expect(JSON.stringify(res.body)).toContain(STOCK_NOT_EDITABLE);

      // Tampoco con el stock que ya tiene.
      await auth(server().patch(`/materials/${fx.materialId}`).send({ currentStock: 100 })).expect(
        400,
      );

      const material = await prisma.material.findUniqueOrThrow({ where: { id: fx.materialId } });
      expect(material.name).toBe('Anilla test');
      expect(Number(material.currentStock)).toBe(100);
      expect(await prisma.stockMovement.count({ where: { materialId: fx.materialId } })).toBe(0);
    });
  });

  describe('el stock inicial de un insumo nuevo', () => {
    const nuevo = { name: 'Caja kraft', type: 'PACKAGING', unit: 'UNIT' };

    it('queda como su primer movimiento', async () => {
      const creado = (
        await auth(
          server()
            .post('/materials')
            .send({ ...nuevo, currentStock: 7 }),
        ).expect(201)
      ).body;
      expect(creado.currentStock).toBe(7);
      expect(await history(creado.id)).toEqual([
        expect.objectContaining({
          type: 'ADJUSTMENT',
          quantity: 7,
          notes: INITIAL_STOCK_NOTE,
          createdById: fx.userId,
        }),
      ]);
    });

    it('sin stock inicial no deja movimiento', async () => {
      const creado = (await auth(server().post('/materials').send(nuevo)).expect(201)).body;
      expect(creado.currentStock).toBe(0);
      expect(await history(creado.id)).toEqual([]);
    });

    it('sin permiso para ajustar el stock, se crea sin stock inicial', async () => {
      const sinStock = await accessTokenWith(app, ['material:read', 'material:write']);
      await auth(
        server()
          .post('/materials')
          .send({ ...nuevo, currentStock: 7 }),
        sinStock,
      ).expect(403);
      expect(await prisma.material.count({ where: { name: 'Caja kraft' } })).toBe(0);

      await auth(server().post('/materials').send(nuevo), sinStock).expect(201);
      expect(await prisma.material.count({ where: { name: 'Caja kraft' } })).toBe(1);
    });
  });
});
