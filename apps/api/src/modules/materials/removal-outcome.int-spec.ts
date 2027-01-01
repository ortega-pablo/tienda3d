import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
  CustomerSource,
  MaterialType,
  MaterialUnit,
  QuoteType,
  StockMovementType,
  WebDeliveryMethod,
  WebOrderPayment,
  WebPaymentMethod,
} from '@prisma/client';
import type { RemovalResultDto } from '@tienda3d/shared';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { HttpExceptionFilter } from '@/common/filters/http-exception.filter';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { PrismaService } from '@/common/prisma/prisma.service';
import { accessTokenWith, seedFixtures, truncateAll, type Fixtures } from '../../../test/harness';

/**
 * F27·4: borrar un insumo, un proveedor, un canal o un cliente dice qué pasó.
 * Lo que tiene historia no se borra, queda inactivo: un insumo con movimientos
 * de stock o en una receta, un proveedor con precios cargados, un canal o un
 * cliente con cotizaciones, y un cliente con pedidos o solicitudes de la tienda
 * (F27·13). Antes los cuatro `DELETE` contestaban 204 en los dos
 * casos y el panel avisaba "eliminado" aunque hubiera quedado inactivo; ahora
 * contestan 200 con `{ outcome: 'deleted' | 'deactivated' }`, y el panel lo
 * repite. Se prueba por HTTP, como lo usa el panel.
 */
describe('[int] Borrar dice si se eliminó o se desactivó (F27·4)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let fx: Fixtures;
  let token: string;
  let quotes: number;

  const remove = (path: string) =>
    request(app.getHttpServer()).delete(path).set('Authorization', `Bearer ${token}`);
  /** Borra y devuelve lo que la API dice que pasó. */
  const outcomeOf = async (path: string): Promise<RemovalResultDto> =>
    (await remove(path).expect(200)).body as RemovalResultDto;

  /** La historia de un canal o de un cliente: una cotización que lo usa. */
  const quoteWith = (data: { channelId?: string; customerId?: string }) =>
    prisma.quote.create({
      data: {
        code: `C-2026-${String(++quotes).padStart(4, '0')}`,
        type: QuoteType.PRODUCT,
        customerName: 'Mostrador',
        ...data,
      },
    });
  /** La historia de un insumo: un movimiento de stock. */
  const movementOf = (materialId: string) =>
    prisma.stockMovement.create({
      data: {
        materialId,
        type: StockMovementType.ADJUSTMENT,
        quantity: 1,
        createdById: fx.userId,
      },
    });
  /** Un filamento, o un color de un filamento. */
  const filament = (name: string, parentId?: string) =>
    prisma.material.create({
      data: {
        name,
        type: MaterialType.FILAMENT,
        unit: MaterialUnit.KG,
        ...(parentId ? { parentId, color: name } : {}),
      },
    });
  const activeByName = async (ids: string[]) =>
    Object.fromEntries(
      (await prisma.material.findMany({ where: { id: { in: ids } } })).map((m) => [
        m.name,
        m.isActive,
      ]),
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
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await truncateAll(prisma);
    fx = await seedFixtures(prisma);
    quotes = 0;
    // Los permisos de escritura de los cuatro, sin "Ver costos y márgenes".
    token = await accessTokenWith(
      app,
      ['material:write', 'supplier:write', 'channel:write', 'customer:write'],
      fx.userId,
    );
  });

  describe('insumos', () => {
    it('uno sin historia se elimina', async () => {
      const { id } = await prisma.material.create({
        data: { name: 'Caja', type: MaterialType.PACKAGING, unit: MaterialUnit.UNIT },
      });

      expect(await outcomeOf(`/materials/${id}`)).toEqual({ outcome: 'deleted' });
      expect(await prisma.material.findUnique({ where: { id } })).toBeNull();
    });

    it('uno en la receta de un producto se desactiva', async () => {
      // La anilla de las fixtures está en la receta del producto.
      expect(await outcomeOf(`/materials/${fx.materialId}`)).toEqual({ outcome: 'deactivated' });
      expect(await activeByName([fx.materialId])).toEqual({ 'Anilla test': false });
    });

    it('uno con movimientos de stock se desactiva', async () => {
      const { id } = await prisma.material.create({
        data: { name: 'Bolsa', type: MaterialType.PACKAGING, unit: MaterialUnit.UNIT },
      });
      await movementOf(id);

      expect(await outcomeOf(`/materials/${id}`)).toEqual({ outcome: 'deactivated' });
      expect(await activeByName([id])).toEqual({ Bolsa: false });
    });

    it('un color sin movimientos se elimina, y uno con movimientos se desactiva', async () => {
      const petg = await filament('PETG');
      const rojo = await filament('Rojo', petg.id);
      const azul = await filament('Azul', petg.id);
      await movementOf(azul.id);

      expect(await outcomeOf(`/materials/${rojo.id}`)).toEqual({ outcome: 'deleted' });
      expect(await outcomeOf(`/materials/${azul.id}`)).toEqual({ outcome: 'deactivated' });

      // El filamento no cambia.
      expect(await activeByName([petg.id, rojo.id, azul.id])).toEqual({ PETG: true, Azul: false });
    });

    it('un filamento con un color con movimientos se desactiva junto con sus colores', async () => {
      const petg = await filament('PETG');
      const rojo = await filament('Rojo', petg.id);
      const azul = await filament('Azul', petg.id);
      await movementOf(rojo.id);

      expect(await outcomeOf(`/materials/${petg.id}`)).toEqual({ outcome: 'deactivated' });
      expect(await activeByName([petg.id, rojo.id, azul.id])).toEqual({
        PETG: false,
        Rojo: false,
        Azul: false,
      });
    });

    it('un filamento sin historia se elimina con sus colores', async () => {
      const petg = await filament('PETG');
      const rojo = await filament('Rojo', petg.id);

      expect(await outcomeOf(`/materials/${petg.id}`)).toEqual({ outcome: 'deleted' });
      expect(await activeByName([petg.id, rojo.id])).toEqual({});
    });
  });

  describe('proveedores', () => {
    it('uno con precios cargados se desactiva, y uno sin precios se elimina', async () => {
      const conPrecios = await prisma.supplier.findFirstOrThrow({
        where: { name: 'Proveedor test' },
      });
      const sinPrecios = await prisma.supplier.create({ data: { name: 'Proveedor nuevo' } });

      expect(await outcomeOf(`/suppliers/${conPrecios.id}`)).toEqual({ outcome: 'deactivated' });
      expect(await outcomeOf(`/suppliers/${sinPrecios.id}`)).toEqual({ outcome: 'deleted' });

      expect(await prisma.supplier.findMany({ select: { name: true, isActive: true } })).toEqual([
        { name: 'Proveedor test', isActive: false },
      ]);
    });
  });

  describe('canales', () => {
    it('uno con cotizaciones se desactiva, y uno sin cotizaciones se elimina', async () => {
      const usado = await prisma.channel.create({ data: { name: 'Feria', slug: 'feria' } });
      const nuevo = await prisma.channel.create({ data: { name: 'Instagram', slug: 'instagram' } });
      await quoteWith({ channelId: usado.id });

      expect(await outcomeOf(`/channels/${usado.id}`)).toEqual({ outcome: 'deactivated' });
      expect(await outcomeOf(`/channels/${nuevo.id}`)).toEqual({ outcome: 'deleted' });

      const rows = await prisma.channel.findMany({ where: { id: { in: [usado.id, nuevo.id] } } });
      expect(rows.map((c) => [c.name, c.isActive])).toEqual([['Feria', false]]);
    });
  });

  describe('clientes', () => {
    it('uno con cotizaciones se desactiva, y uno sin cotizaciones se elimina', async () => {
      const conHistoria = await prisma.customer.create({ data: { name: 'Librería Sur' } });
      const sinHistoria = await prisma.customer.create({ data: { name: 'Kiosco Norte' } });
      await quoteWith({ customerId: conHistoria.id });

      expect(await outcomeOf(`/customers/${conHistoria.id}`)).toEqual({ outcome: 'deactivated' });
      expect(await outcomeOf(`/customers/${sinHistoria.id}`)).toEqual({ outcome: 'deleted' });

      expect(await prisma.customer.findMany({ select: { name: true, isActive: true } })).toEqual([
        { name: 'Librería Sur', isActive: false },
      ]);
    });

    // F27·13 (D48): un pedido de la tienda cuenta como historia, igual que una
    // cotización. Antes se intentaba borrar y la base lo frenaba con un 409
    // "Operación bloqueada por una referencia existente".
    it('uno con pedidos de la tienda y sin cotizaciones se desactiva, con su auditoría', async () => {
      const comprador = await prisma.customer.create({
        data: { name: 'Ana Web', email: 'ana@example.com', source: CustomerSource.WEB },
      });
      const sinHistoria = await prisma.customer.create({ data: { name: 'Kiosco Norte' } });
      const pedido = await prisma.webOrder.create({
        data: {
          code: 'W-2026-0001',
          externalId: 'sitio-pedido-1',
          number: 1001,
          customerId: comprador.id,
          paymentMethod: WebPaymentMethod.BANK_TRANSFER,
          paymentStatus: WebOrderPayment.APPROVED,
          deliveryMethod: WebDeliveryMethod.PICKUP,
          shippingLabel: 'Retiro en el local',
          subtotalCents: 1_500_000,
          totalCents: 1_500_000,
          placedAt: new Date('2026-12-01T15:00:00Z'),
        },
      });

      expect(await outcomeOf(`/customers/${comprador.id}`)).toEqual({ outcome: 'deactivated' });
      expect(await outcomeOf(`/customers/${sinHistoria.id}`)).toEqual({ outcome: 'deleted' });

      // Queda inactivo con su pedido, y el otro ya no está.
      expect(await prisma.customer.findMany({ select: { name: true, isActive: true } })).toEqual([
        { name: 'Ana Web', isActive: false },
      ]);
      expect(await prisma.webOrder.findUniqueOrThrow({ where: { id: pedido.id } })).toMatchObject({
        customerId: comprador.id,
      });

      const auditOf = (entityId: string) =>
        prisma.auditLog.findMany({
          where: { entity: 'Customer', entityId },
          select: { action: true, actorId: true, before: true, after: true },
        });
      expect(await auditOf(comprador.id)).toEqual([
        {
          action: 'deactivate',
          actorId: fx.userId,
          before: { name: 'Ana Web', isActive: true },
          after: { name: 'Ana Web', isActive: false },
        },
      ]);
      expect(await auditOf(sinHistoria.id)).toEqual([
        expect.objectContaining({ action: 'delete', after: null }),
      ]);
    });

    // D48 ampliada: una solicitud de personalización de la tienda también es
    // historia, aunque no haya llegado a cotización.
    it('uno con solo una solicitud de la tienda se desactiva y conserva la solicitud', async () => {
      const cliente = await prisma.customer.create({
        data: { name: 'Bruno Web', email: 'bruno@example.com', source: CustomerSource.WEB },
      });
      const solicitud = await prisma.webQuoteRequest.create({
        data: {
          externalId: 'sitio-solicitud-1',
          customerId: cliente.id,
          name: 'Bruno Web',
          email: 'bruno@example.com',
          idea: 'Un soporte para el celular',
          requestedAt: new Date('2026-12-01T15:00:00Z'),
        },
      });

      expect(await outcomeOf(`/customers/${cliente.id}`)).toEqual({ outcome: 'deactivated' });
      expect(await prisma.customer.findUniqueOrThrow({ where: { id: cliente.id } })).toMatchObject({
        isActive: false,
      });
      expect(
        await prisma.webQuoteRequest.findUniqueOrThrow({ where: { id: solicitud.id } }),
      ).toMatchObject({ customerId: cliente.id });
    });
  });

  it('borrar uno que no existe sigue dando 404', async () => {
    for (const path of ['/materials', '/suppliers', '/channels', '/customers']) {
      await remove(`${path}/no-existe`).expect(404);
    }
  });
});
