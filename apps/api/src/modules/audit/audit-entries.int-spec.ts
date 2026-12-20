import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { MaterialType, MaterialUnit, QuoteType } from '@prisma/client';
import type { AuditActorDto, AuditLogDto } from '@tienda3d/shared';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { HttpExceptionFilter } from '@/common/filters/http-exception.filter';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { PrismaService } from '@/common/prisma/prisma.service';
import { accessTokenWith, seedFixtures, truncateAll, type Fixtures } from '../../../test/harness';

/** Todo lo que hace el admin en estos tests, con "Ver costos y márgenes" y las notas de los productos. */
const ADMIN = [
  'audit:read',
  'customer:read',
  'customer:write',
  'customer:portal:manage',
  'user:read',
  'user:manage',
  'product:read',
  'product:write',
  'material:read',
  'material:write',
  'stock:write',
  'supplier:read',
  'supplier:write',
  'channel:read',
  'channel:write',
  'parameter:read',
  'parameter:write',
  'pricing:margins:read',
];

/** La contraseña inicial de un usuario nuevo y la temporal: nunca van a la auditoría. */
const INITIAL_PASSWORD = 'clave-inicial-del-alta';
const TEMPORARY_PASSWORD = 'temporal-para-volver-a-entrar';

/**
 * F27·8 (D39): la auditoría registra, con quién lo hizo y el antes y el después,
 * los clientes (ficha y condiciones, catálogo en la tienda, categorías y
 * compromisos, suspenderlos o reactivarlos a mano, productos asignados y
 * borrado), los usuarios del panel (alta, nombre, rol, activo; la contraseña
 * temporal y el desbloqueo ya estaban), los productos con sus piezas, los
 * insumos con sus ajustes de stock, los precios de los proveedores, los
 * proveedores y los canales con su comisión. La pantalla filtra por entidad y
 * por usuario, y sin "Ver costos y márgenes" no muestra costos ni markups
 * (F25·8). Todo por HTTP, como lo usa el panel.
 */
describe('[int] La auditoría registra clientes, usuarios, catálogo, proveedores y canales (F27·8)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let fx: Fixtures;
  let admin: string;
  let machineId: string;

  const http = () => request(app.getHttpServer());
  const as = (token: string) => {
    const auth = (r: request.Test) => r.set('Authorization', `Bearer ${token}`);
    return {
      get: (path: string) => auth(http().get(path)),
      post: (path: string, body: object = {}) => auth(http().post(path)).send(body),
      put: (path: string, body: object) => auth(http().put(path)).send(body),
      patch: (path: string, body: object) => auth(http().patch(path)).send(body),
      delete: (path: string) => auth(http().delete(path)),
    };
  };

  /** Lo que muestra la pantalla de auditoría con esos filtros, del más viejo al más nuevo. */
  const audit = async (
    query: { entity?: string; actorId?: string },
    token = admin,
  ): Promise<AuditLogDto[]> => {
    const params = new URLSearchParams({ limit: '500', ...query });
    const res = await as(token).get(`/audit?${params}`).expect(200);
    return (res.body as AuditLogDto[]).reverse();
  };
  /** Las entradas de una entidad con esa acción. */
  const withAction = (entries: AuditLogDto[], action: string) =>
    entries.filter((e) => e.action === action);
  const actions = (entries: AuditLogDto[]) => entries.map((e) => e.action);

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
    admin = await accessTokenWith(app, ADMIN, fx.userId);
    machineId = (await prisma.machine.findFirstOrThrow()).id;
  });

  describe('clientes', () => {
    it('la ficha, sus condiciones, el catálogo en la tienda y el borrado', async () => {
      const created = await as(admin)
        .post('/customers', { name: 'Bazar Sur', type: 'WHOLESALE', phone: '11 4000-0000' })
        .expect(201);
      const id = created.body.id as string;
      await as(admin)
        .patch(`/customers/${id}`, {
          name: 'Bazar Sur',
          phone: '11 5000-0000',
          notes: 'Paga a 30 días',
          skipMarketing: true,
          hasPortalAccess: true,
        })
        .expect(200);
      // Guardar la ficha sin cambios no deja una entrada vacía.
      await as(admin).patch(`/customers/${id}`, { name: 'Bazar Sur' }).expect(200);
      // Con una cotización no se borra: queda inactivo (F27·4).
      await prisma.quote.create({
        data: {
          code: 'C-2026-0001',
          type: QuoteType.PRODUCT,
          customerName: 'Bazar Sur',
          customerId: id,
        },
      });
      await as(admin).delete(`/customers/${id}`).expect(200, { outcome: 'deactivated' });
      const special = await as(admin)
        .post('/customers', { name: 'Estudio Norte', type: 'SPECIAL' })
        .expect(201);
      await as(admin).delete(`/customers/${special.body.id}`).expect(200, { outcome: 'deleted' });

      const entries = await audit({ entity: 'Customer' });
      expect(actions(entries)).toEqual(['create', 'update', 'deactivate', 'create', 'delete']);
      expect(entries.every((e) => e.actorId === fx.userId && e.actorName === 'Test')).toBe(true);
      expect(entries[0]).toMatchObject({
        entityId: id,
        before: null,
        after: {
          name: 'Bazar Sur',
          type: 'WHOLESALE',
          phone: '11 4000-0000',
          hasPortalAccess: false,
        },
      });
      // Solo lo que cambió, y el nombre para saber de quién es.
      expect(entries[1]).toMatchObject({
        entityId: id,
        before: {
          name: 'Bazar Sur',
          phone: '11 4000-0000',
          notes: null,
          skipMarketing: false,
          hasPortalAccess: false,
        },
        after: {
          name: 'Bazar Sur',
          phone: '11 5000-0000',
          notes: 'Paga a 30 días',
          skipMarketing: true,
          hasPortalAccess: true,
        },
      });
      expect(Object.keys(entries[1]!.after as object).sort()).toEqual(
        ['hasPortalAccess', 'name', 'notes', 'phone', 'skipMarketing'].sort(),
      );
      expect(entries[2]).toMatchObject({
        before: { name: 'Bazar Sur', isActive: true },
        after: { name: 'Bazar Sur', isActive: false },
      });
      expect(entries[4]).toMatchObject({
        entityId: special.body.id,
        before: { name: 'Estudio Norte', type: 'SPECIAL' },
        after: null,
      });
    });

    it('sus categorías y compromisos, y suspenderlos o reactivarlos a mano', async () => {
      const { body: customer } = await as(admin)
        .post('/customers', { name: 'Bazar Sur', type: 'WHOLESALE' })
        .expect(201);
      const path = `/customers/${customer.id}/commitments`;
      await as(admin)
        .post(path, { categoryId: fx.categoryId, minTierQty: 10, monthlyCommitmentQty: 50 })
        .expect(201);
      await as(admin).post(path, { categoryId: fx.categoryId, minTierQty: 20 }).expect(201);
      const commitment = await prisma.customerCategoryCommitment.findFirstOrThrow();
      await as(admin).patch(`${path}/${commitment.id}/suspension`, { suspend: true }).expect(200);
      await as(admin).patch(`${path}/${commitment.id}/suspension`, { suspend: false }).expect(200);
      await as(admin).delete(`${path}/${commitment.id}`).expect(204);

      const entries = await audit({ entity: 'CustomerCategoryCommitment' });
      expect(actions(entries)).toEqual(['create', 'update', 'suspend', 'reactivate', 'delete']);
      const names = { customer: 'Bazar Sur', category: 'Cat test' };
      expect(entries[0]).toMatchObject({
        entityId: commitment.id,
        actorId: fx.userId,
        after: { ...names, minTierQty: 10, monthlyCommitmentQty: 50 },
      });
      expect(entries[1]).toMatchObject({
        before: { ...names, minTierQty: 10 },
        after: { ...names, minTierQty: 20 },
      });
      expect(entries[2]).toMatchObject({
        before: { ...names, isWholesaleSuspended: false, suspensionReason: null },
        after: { ...names, isWholesaleSuspended: true, suspensionReason: 'MANUAL_ADMIN' },
      });
      expect(entries[3]).toMatchObject({
        before: { isWholesaleSuspended: true },
        after: { isWholesaleSuspended: false, suspensionReason: null, suspendedAt: null },
      });
      expect(entries[4]).toMatchObject({ before: { ...names, minTierQty: 20 }, after: null });
    });

    it('los productos de un cliente especial, con su markup', async () => {
      const { body: customer } = await as(admin)
        .post('/customers', { name: 'Estudio Norte', type: 'SPECIAL' })
        .expect(201);
      const path = `/customers/${customer.id}/products`;
      await as(admin).post(path, { productId: fx.productId, customMarkupPct: 35 }).expect(201);
      await as(admin).post(path, { productId: fx.productId, customMarkupPct: 40 }).expect(201);
      await as(admin).delete(`${path}/${fx.productId}`).expect(204);

      const entries = await audit({ entity: 'CustomerProduct' });
      expect(actions(entries)).toEqual(['create', 'update', 'delete']);
      const names = { customer: 'Estudio Norte', product: 'Producto test' };
      expect(entries[0]).toMatchObject({
        entityId: `${customer.id}:${fx.productId}`,
        after: { ...names, customMarkupPct: 35 },
      });
      expect(entries[1]).toMatchObject({
        before: { ...names, customMarkupPct: 35 },
        after: { ...names, customMarkupPct: 40 },
      });
      expect(entries[2]).toMatchObject({ before: { ...names, customMarkupPct: 40 }, after: null });
    });
  });

  describe('usuarios del panel', () => {
    it('alta, nombre, rol y activo, sin la contraseña', async () => {
      const ventas = await prisma.role.create({ data: { name: 'ventas' } });
      const deposito = await prisma.role.create({ data: { name: 'depósito' } });
      const created = await as(admin)
        .post('/users', {
          email: 'ana@plastik.local',
          name: 'Ana',
          password: INITIAL_PASSWORD,
          roleId: ventas.id,
        })
        .expect(201);
      const id = created.body.id as string;
      await as(admin).patch(`/users/${id}`, { name: 'Ana Gómez', roleId: deposito.id }).expect(200);
      await as(admin).patch(`/users/${id}`, { isActive: false }).expect(200);
      await as(admin).patch(`/users/${id}`, { isActive: true }).expect(200);
      await as(admin).patch(`/users/${id}/password`, { password: TEMPORARY_PASSWORD }).expect(200);
      await as(admin).patch(`/users/${id}/unlock`, {}).expect(200);

      const entries = await audit({ entity: 'User' });
      expect(actions(entries)).toEqual([
        'create',
        'update',
        'update',
        'update',
        'set-temporary-password',
        'unlock',
      ]);
      expect(entries.every((e) => e.entityId === id && e.actorId === fx.userId)).toBe(true);
      expect(entries[0]!.after).toEqual({
        email: 'ana@plastik.local',
        name: 'Ana',
        role: 'ventas',
        isActive: true,
      });
      expect(entries[1]).toMatchObject({
        before: { email: 'ana@plastik.local', name: 'Ana', role: 'ventas' },
        after: { email: 'ana@plastik.local', name: 'Ana Gómez', role: 'depósito' },
      });
      expect(entries[2]).toMatchObject({ before: { isActive: true }, after: { isActive: false } });
      expect(entries[3]).toMatchObject({ before: { isActive: false }, after: { isActive: true } });

      // Nunca la contraseña, su hash ni las sesiones.
      const { passwordHash } = await prisma.user.findUniqueOrThrow({ where: { id } });
      const stored = JSON.stringify(
        await prisma.auditLog.findMany({ select: { before: true, after: true } }),
      );
      for (const secret of [INITIAL_PASSWORD, TEMPORARY_PASSWORD, passwordHash, '$argon2']) {
        expect(stored).not.toContain(secret);
      }
      expect(stored).not.toMatch(/password|token|hash/i);
    });
  });

  describe('catálogo', () => {
    const productBody = (pieces: object[], extra: object = {}) => ({
      name: 'Maceta Geo',
      marketingMonthly: 0,
      estimatedUnitsMonth: 10,
      assemblyMinutes: 5,
      managementMinutes: 2,
      machineId,
      categoryId: fx.categoryId,
      pieces,
      materials: [{ materialId: fx.materialId, quantity: 1 }],
      ...extra,
    });

    it('los productos y sus piezas, archivarlos, reactivarlos y borrarlos', async () => {
      const cuerpo = {
        name: 'Cuerpo',
        grams: 120,
        printMinutes: 180,
        defaultFilamentId: fx.filamentId,
      };
      const { body: product } = await as(admin)
        .post('/products', productBody([cuerpo], { notes: 'Molde nuevo' }))
        .expect(201);
      await as(admin)
        .put(
          `/products/${product.id}`,
          productBody(
            [
              { ...cuerpo, id: product.pieces[0].id, grams: 130 },
              { name: 'Plato', grams: 40, printMinutes: 60, defaultFilamentId: fx.filamentId },
            ],
            { notes: 'Molde nuevo' },
          ),
        )
        .expect(200);
      await as(admin).patch(`/products/${product.id}`, { isActive: false }).expect(200);
      await as(admin).patch(`/products/${product.id}`, { isActive: true }).expect(200);
      await as(admin).delete(`/products/${product.id}`).expect(204);

      const entries = await audit({ entity: 'Product' });
      expect(actions(entries)).toEqual(['create', 'update', 'deactivate', 'reactivate', 'delete']);
      expect(entries[0]).toMatchObject({
        entityId: product.id,
        after: {
          name: 'Maceta Geo',
          notes: 'Molde nuevo',
          category: 'Cat test',
          machine: 'A1 test',
          pieces: [{ name: 'Cuerpo', grams: 120, printMinutes: 180, filament: 'PLA test' }],
          materials: [{ material: 'Anilla test', quantity: 1 }],
        },
      });
      // Las piezas, con cómo eran y cómo quedaron.
      expect(entries[1]).toMatchObject({
        before: { name: 'Maceta Geo', pieces: [{ name: 'Cuerpo', grams: 120 }] },
        after: {
          name: 'Maceta Geo',
          pieces: [
            { name: 'Cuerpo', grams: 130 },
            { name: 'Plato', grams: 40 },
          ],
        },
      });
      expect(Object.keys(entries[1]!.after as object).sort()).toEqual(['name', 'pieces']);
      expect(entries[2]).toMatchObject({ before: { isActive: true }, after: { isActive: false } });
      expect(entries[3]).toMatchObject({ before: { isActive: false }, after: { isActive: true } });
      expect(entries[4]).toMatchObject({ before: { name: 'Maceta Geo' }, after: null });
    });

    it('los insumos, sus ajustes de stock, borrarlos y reactivarlos', async () => {
      const { body: material } = await as(admin)
        .post('/materials', {
          name: 'Caja kraft',
          type: 'PACKAGING',
          unit: 'UNIT',
          currentStock: 20,
          replenishmentMarkupPct: 10,
        })
        .expect(201);
      await as(admin)
        .patch(`/materials/${material.id}`, { wastePct: 2, replenishmentMarkupPct: 12 })
        .expect(200);
      await as(admin)
        .post(`/materials/${material.id}/stock-adjust`, { delta: -3, notes: 'Rotas' })
        .expect(201);
      // Con movimientos no se borra: queda inactivo (F27·4) y se reactiva (F26·5).
      await as(admin).delete(`/materials/${material.id}`).expect(200, { outcome: 'deactivated' });
      await as(admin).patch(`/materials/${material.id}`, { isActive: true }).expect(200);

      const entries = await audit({ entity: 'Material' });
      expect(actions(entries)).toEqual([
        'create',
        'update',
        'stock-adjust',
        'deactivate',
        'update',
      ]);
      expect(entries[0]).toMatchObject({
        entityId: material.id,
        after: { name: 'Caja kraft', currentStock: 20, replenishmentMarkupPct: 10 },
      });
      expect(entries[1]).toMatchObject({
        before: { name: 'Caja kraft', wastePct: 5, replenishmentMarkupPct: 10 },
        after: { name: 'Caja kraft', wastePct: 2, replenishmentMarkupPct: 12 },
      });
      expect(entries[2]).toMatchObject({
        before: { name: 'Caja kraft', currentStock: 20 },
        after: { name: 'Caja kraft', currentStock: 17, delta: -3, notes: 'Rotas' },
      });
      expect(entries[3]).toMatchObject({ before: { isActive: true }, after: { isActive: false } });
      expect(entries[4]).toMatchObject({ before: { isActive: false }, after: { isActive: true } });
    });

    it('un filamento se desactiva con sus colores y un color vuelve con su filamento', async () => {
      const petg = await prisma.material.create({
        data: { name: 'PETG', type: MaterialType.FILAMENT, unit: MaterialUnit.KG },
      });
      const rojo = await prisma.material.create({
        data: {
          name: 'PETG Rojo',
          color: 'Rojo',
          type: MaterialType.FILAMENT,
          unit: MaterialUnit.KG,
          parentId: petg.id,
        },
      });
      await as(admin).post(`/materials/${rojo.id}/stock-adjust`, { delta: 1 }).expect(201);
      await as(admin).delete(`/materials/${petg.id}`).expect(200, { outcome: 'deactivated' });
      await as(admin).patch(`/materials/${rojo.id}`, { isActive: true }).expect(200);

      const entries = await audit({ entity: 'Material' });
      expect(withAction(entries, 'deactivate')).toMatchObject([
        { entityId: petg.id, after: { name: 'PETG', isActive: false, colors: ['PETG Rojo'] } },
      ]);
      expect(withAction(entries, 'update')).toMatchObject([
        {
          entityId: rojo.id,
          before: { name: 'PETG Rojo', isActive: false },
          after: { name: 'PETG Rojo', isActive: true, alsoReactivated: ['PETG'] },
        },
      ]);
    });

    it('los precios de los proveedores: cargar, marcar vigente y borrar', async () => {
      const old = await prisma.supplierMaterial.findFirstOrThrow({
        where: { materialId: fx.filamentId },
      });
      const path = `/materials/${fx.filamentId}/prices`;
      const { body: price } = await as(admin)
        .post(path, { supplierId: old.supplierId, price: 25_000, setCurrent: true })
        .expect(201);
      await as(admin).patch(`${path}/${old.id}/current`, {}).expect(200);
      await as(admin).delete(`${path}/${price.id}`).expect(204);

      const entries = await audit({ entity: 'SupplierMaterial' });
      expect(actions(entries)).toEqual(['create', 'set-current', 'delete']);
      const names = { material: 'PLA test', supplier: 'Proveedor test' };
      // Pasó a ser el vigente: el "antes" es el que lo era.
      expect(entries[0]).toMatchObject({
        entityId: price.id,
        before: { ...names, price: 20_000, isCurrent: true },
        after: { ...names, price: 25_000, isCurrent: true },
      });
      expect(entries[1]).toMatchObject({
        entityId: old.id,
        before: { ...names, price: 25_000 },
        after: { ...names, price: 20_000, isCurrent: true },
      });
      expect(entries[2]).toMatchObject({ before: { ...names, price: 25_000 }, after: null });
    });

    it('los proveedores y los canales con su comisión', async () => {
      const { body: supplier } = await as(admin)
        .post('/suppliers', { name: 'Filamentos del Sur' })
        .expect(201);
      await as(admin).patch(`/suppliers/${supplier.id}`, { phone: '0223 400-0000' }).expect(200);
      await as(admin).delete(`/suppliers/${supplier.id}`).expect(200, { outcome: 'deleted' });
      // El de las fixtures tiene precios: queda inactivo y se reactiva.
      const withPrices = await prisma.supplier.findFirstOrThrow({
        where: { name: 'Proveedor test' },
      });
      await as(admin).delete(`/suppliers/${withPrices.id}`).expect(200, { outcome: 'deactivated' });
      await as(admin).patch(`/suppliers/${withPrices.id}`, { isActive: true }).expect(200);

      const suppliers = await audit({ entity: 'Supplier' });
      expect(actions(suppliers)).toEqual(['create', 'update', 'delete', 'deactivate', 'update']);
      expect(suppliers[1]).toMatchObject({
        before: { name: 'Filamentos del Sur', phone: null },
        after: { name: 'Filamentos del Sur', phone: '0223 400-0000' },
      });
      expect(suppliers[4]).toMatchObject({
        entityId: withPrices.id,
        before: { name: 'Proveedor test', isActive: false },
        after: { name: 'Proveedor test', isActive: true },
      });

      const { body: channel } = await as(admin)
        .post('/channels', { name: 'Feria', slug: 'feria', commissionPct: 3, taxMode: 'SIMPLE' })
        .expect(201);
      await as(admin).patch(`/channels/${channel.id}`, { commissionPct: 5 }).expect(200);
      await as(admin).delete(`/channels/${channel.id}`).expect(200, { outcome: 'deleted' });

      const channels = await audit({ entity: 'Channel' });
      expect(actions(channels)).toEqual(['create', 'update', 'delete']);
      expect(channels[0]).toMatchObject({
        entityId: channel.id,
        after: { name: 'Feria', slug: 'feria', commissionPct: 3, taxMode: 'SIMPLE' },
      });
      expect(channels[1]).toMatchObject({
        before: { name: 'Feria', commissionPct: 3 },
        after: { name: 'Feria', commissionPct: 5 },
      });
      expect(Object.keys(channels[1]!.after as object).sort()).toEqual(['commissionPct', 'name']);
      expect(channels[2]).toMatchObject({
        before: { name: 'Feria', commissionPct: 5 },
        after: null,
      });
    });
  });

  describe('la pantalla', () => {
    it('filtra por entidad y por usuario, y ofrece quienes hicieron cambios', async () => {
      const operator = await accessTokenWith(app, ['customer:write', 'supplier:write']);
      const operatorId = (await prisma.user.findFirstOrThrow({ where: { NOT: { id: fx.userId } } }))
        .id;
      await as(admin).post('/customers', { name: 'Del admin' }).expect(201);
      await as(admin).post('/suppliers', { name: 'Del admin' }).expect(201);
      await as(operator).post('/customers', { name: 'Del operador' }).expect(201);
      await as(operator).post('/suppliers', { name: 'Del operador' }).expect(201);

      const byOperator = await audit({ actorId: operatorId });
      expect(byOperator.map((e) => [e.entity, (e.after as { name: string }).name])).toEqual([
        ['Customer', 'Del operador'],
        ['Supplier', 'Del operador'],
      ]);
      const adminCustomers = await audit({ entity: 'Customer', actorId: fx.userId });
      expect(adminCustomers.map((e) => (e.after as { name: string }).name)).toEqual(['Del admin']);
      expect((await audit({ entity: 'Supplier' })).map((e) => e.actorId)).toEqual([
        fx.userId,
        operatorId,
      ]);

      const actors = (await as(admin).get('/audit/actors').expect(200)).body as AuditActorDto[];
      expect(actors.map((a) => a.id).sort()).toEqual([fx.userId, operatorId].sort());
      expect(actors.find((a) => a.id === fx.userId)).toEqual({
        id: fx.userId,
        name: 'Test',
        email: 'test@plastik.local',
      });

      // Sin audit:read no se ve nada.
      await as(operator).get('/audit').expect(403);
      await as(operator).get('/audit/actors').expect(403);
    });

    it('sin "Ver costos y márgenes" no muestra costos ni markups, ni las notas sin parameter:write', async () => {
      const viewer = await accessTokenWith(app, ['audit:read']);
      // Un precio, el recargo de un insumo, el markup de un cliente especial,
      // un parámetro de costo y otro que no lo es, y las notas de un producto.
      await as(admin)
        .post(`/materials/${fx.filamentId}/prices`, {
          supplierId: (await prisma.supplier.findFirstOrThrow()).id,
          price: 25_000,
          setCurrent: true,
        })
        .expect(201);
      await as(admin)
        .patch(`/materials/${fx.materialId}`, { wastePct: 2, replenishmentMarkupPct: 30 })
        .expect(200);
      const { body: special } = await as(admin)
        .post('/customers', { name: 'Estudio Norte', type: 'SPECIAL' })
        .expect(201);
      await as(admin)
        .post(`/customers/${special.id}/products`, {
          productId: fx.productId,
          customMarkupPct: 35,
          notes: 'Logo',
        })
        .expect(201);
      await as(admin)
        .patch('/parameters', { values: { labor_hour_cost: '5500', price_rounding_step: '100' } })
        .expect(200);
      await as(admin)
        .put(`/products/${fx.productId}`, {
          name: 'Producto test',
          notes: 'Pedir el molde',
          marketingMonthly: 0,
          estimatedUnitsMonth: 1,
          assemblyMinutes: 6,
          managementMinutes: 4,
          machineId,
          categoryId: fx.categoryId,
          pieces: [
            { name: 'Cuerpo', grams: 60, printMinutes: 90, defaultFilamentId: fx.filamentId },
          ],
          materials: [{ materialId: fx.materialId, quantity: 2 }],
        })
        .expect(200);

      const [price] = await audit({ entity: 'SupplierMaterial' }, viewer);
      expect(price).toMatchObject({ action: 'create', before: null, after: null, redacted: true });
      const [material] = await audit({ entity: 'Material' }, viewer);
      expect(material).toMatchObject({
        before: { name: 'Anilla test', wastePct: 0 },
        after: { name: 'Anilla test', wastePct: 2 },
        redacted: true,
      });
      expect(JSON.stringify(material)).not.toContain('replenishmentMarkupPct');
      const [override] = await audit({ entity: 'CustomerProduct' }, viewer);
      expect(override).toMatchObject({
        after: { customer: 'Estudio Norte', product: 'Producto test', notes: 'Logo' },
        redacted: true,
      });
      expect(JSON.stringify(override)).not.toContain('customMarkupPct');
      const params = await audit({ entity: 'GlobalParam' }, viewer);
      expect(params.find((e) => e.entityId === 'labor_hour_cost')).toMatchObject({
        before: null,
        after: null,
        redacted: true,
      });
      expect(params.find((e) => e.entityId === 'price_rounding_step')).toMatchObject({
        after: { value: '100' },
        redacted: false,
      });
      const [product] = await audit({ entity: 'Product' }, viewer);
      expect(product).toMatchObject({ redacted: true });
      expect(JSON.stringify(product)).not.toContain('Pedir el molde');
      expect(product!.after).toMatchObject({ pieces: [{ grams: 60 }] });
      // Una entrada sin costos sale entera.
      const [customer] = await audit({ entity: 'Customer' }, viewer);
      expect(customer).toMatchObject({ after: { name: 'Estudio Norte' }, redacted: false });

      // El admin, con los dos permisos, ve todo.
      const [adminPrice] = await audit({ entity: 'SupplierMaterial' });
      expect(adminPrice).toMatchObject({ after: { price: 25_000 }, redacted: false });
      expect(withAction(await audit({ entity: 'Material' }), 'update')[0]).toMatchObject({
        after: { replenishmentMarkupPct: 30 },
        redacted: false,
      });
      expect((await audit({ entity: 'Product' }))[0]).toMatchObject({
        after: { notes: 'Pedir el molde' },
        redacted: false,
      });
    });
  });
});
