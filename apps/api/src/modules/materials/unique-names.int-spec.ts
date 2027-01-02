import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { MaterialType, MaterialUnit, Prisma, PrismaClient } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { HttpExceptionFilter } from '@/common/filters/http-exception.filter';
import { JwtAuthGuard } from '@/common/guards/jwt-auth.guard';
import { PrismaService } from '@/common/prisma/prisma.service';
import { RECALC_TIMER, type RecalcTimer } from '@/modules/web-catalog/web-price-recalc.service';
import { SuppliersService } from '../suppliers/suppliers.service';
import { TEST_DATABASE_URL } from '../../../test/db-url';
import {
  accessTokenWith,
  listenForTests,
  seedFixtures,
  truncateAll,
  type Fixtures,
} from '../../../test/harness';
import { MaterialsService } from './materials.service';

const MIGRATION = '20270101000000_nombres_unicos';

/** El recálculo de precios que programa editar un insumo no corre en esta suite. */
const stoppedTimer: RecalcTimer = {
  setTimeout: () => ({}),
  clearTimeout: () => undefined,
};

/**
 * F27·19 (D64): dos insumos del mismo tipo, dos colores del mismo filamento o
 * dos proveedores no pueden llamarse igual, sin contar mayúsculas ni espacios
 * de más. Crear o editar con el nombre de otro responde 409 con su nombre (y si
 * está desactivado, lo dice); lo frenan los índices únicos de la migración
 * `20270101000000_nombres_unicos`, también cuando otro lo guarda en el medio.
 */
describe('[int] Dos insumos o dos proveedores no pueden llamarse igual (F27·19)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let fx: Fixtures;
  let token: string;

  const auth = (r: request.Test) => r.set('Authorization', `Bearer ${token}`);
  const post = (path: string, body: object) =>
    auth(request(app.getHttpServer()).post(path).send(body));
  const patch = (path: string, body: object) =>
    auth(request(app.getHttpServer()).patch(path).send(body));

  /** Un insumo sin stock ni recetas, de primer nivel o un color de `parentId`. */
  const material = (
    name: string,
    type: MaterialType,
    extra: { parentId?: string; isActive?: boolean } = {},
  ) =>
    prisma.material.create({
      data: {
        name,
        type,
        unit: type === MaterialType.FILAMENT ? MaterialUnit.KG : MaterialUnit.UNIT,
        color: extra.parentId ? name : null,
        ...extra,
      },
    });

  /** El cuerpo del 409, con quién ya usa el nombre. */
  const taken = (message: string, holder: { id: string; name: string; isActive?: boolean }) => ({
    code: 'CONFLICT',
    message,
    details: {
      reason: 'NAME_TAKEN',
      field: 'name',
      takenBy: { id: holder.id, name: holder.name, isActive: holder.isActive ?? true },
    },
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

  describe('un insumo', () => {
    it('crear uno con el nombre de otro del mismo tipo, aunque cambien mayúsculas y espacios, responde 409 con ese nombre', async () => {
      const res = await post('/materials', {
        name: '  anilla   TEST ',
        type: MaterialType.HARDWARE,
        unit: MaterialUnit.UNIT,
      }).expect(409);
      expect(res.body).toMatchObject(
        taken('Ya existe un insumo de tipo Hardware llamado «Anilla test».', {
          id: fx.materialId,
          name: 'Anilla test',
        }),
      );

      // Un filamento de primer nivel también choca con otro de primer nivel.
      expect(
        (
          await post('/materials', {
            name: 'PLA  Test',
            type: MaterialType.FILAMENT,
            unit: MaterialUnit.KG,
          }).expect(409)
        ).body,
      ).toMatchObject(
        taken('Ya existe un insumo de tipo Filamento llamado «PLA test».', {
          id: fx.filamentId,
          name: 'PLA test',
        }),
      );

      expect(await prisma.material.count()).toBe(2);
      expect(await prisma.auditLog.count()).toBe(0);
    });

    it('con el mismo nombre en otro tipo se crea', async () => {
      const res = await post('/materials', {
        name: 'Anilla test',
        type: MaterialType.PACKAGING,
        unit: MaterialUnit.UNIT,
      }).expect(201);
      expect(res.body).toMatchObject({ name: 'Anilla test', type: MaterialType.PACKAGING });
    });

    it('editar uno con el nombre de otro del mismo tipo, o pasarlo al tipo donde está ese nombre, responde 409 con ese nombre', async () => {
      const tornillo = await material('Tornillo M3', MaterialType.HARDWARE);
      const message = 'Ya existe un insumo de tipo Hardware llamado «Anilla test».';
      const holder = { id: fx.materialId, name: 'Anilla test' };

      expect(
        (await patch(`/materials/${tornillo.id}`, { name: 'ANILLA test ' }).expect(409)).body,
      ).toMatchObject(taken(message, holder));

      const caja = await material('anilla test', MaterialType.PACKAGING);
      expect(
        (await patch(`/materials/${caja.id}`, { type: MaterialType.HARDWARE }).expect(409)).body,
      ).toMatchObject(taken(message, holder));

      expect(await prisma.material.findUniqueOrThrow({ where: { id: tornillo.id } })).toMatchObject(
        { name: 'Tornillo M3', type: MaterialType.HARDWARE },
      );
      expect(await prisma.material.findUniqueOrThrow({ where: { id: caja.id } })).toMatchObject({
        name: 'anilla test',
        type: MaterialType.PACKAGING,
      });
      expect(await prisma.auditLog.count()).toBe(0);
    });

    it('cambiarle a uno las mayúsculas o los espacios de su propio nombre se guarda', async () => {
      const res = await patch(`/materials/${fx.materialId}`, { name: 'Anilla Test' }).expect(200);
      expect(res.body).toMatchObject({ id: fx.materialId, name: 'Anilla Test' });
    });

    it('si el que lo usa está desactivado, lo dice para que lo reactiven', async () => {
      await prisma.material.update({ where: { id: fx.materialId }, data: { isActive: false } });
      const holder = { id: fx.materialId, name: 'Anilla test', isActive: false };

      expect(
        (
          await post('/materials', {
            name: 'anilla test',
            type: MaterialType.HARDWARE,
            unit: MaterialUnit.UNIT,
          }).expect(409)
        ).body,
      ).toMatchObject(
        taken(
          'Ya existe un insumo de tipo Hardware llamado «Anilla test», que está desactivado: reactivalo en lugar de crear otro.',
          holder,
        ),
      );

      const tornillo = await material('Tornillo M3', MaterialType.HARDWARE);
      expect(
        (await patch(`/materials/${tornillo.id}`, { name: 'Anilla test' }).expect(409)).body,
      ).toMatchObject(
        taken(
          'Ya existe un insumo de tipo Hardware llamado «Anilla test», que está desactivado: reactivalo o elegí otro nombre.',
          holder,
        ),
      );
    });
  });

  describe('un color', () => {
    const newColor = (name: string, parentId: string) =>
      post('/materials', {
        name,
        type: MaterialType.FILAMENT,
        unit: MaterialUnit.KG,
        parentId,
        color: name.trim(),
      });

    it('crear uno con el nombre de otro color del mismo filamento responde 409 con ese nombre', async () => {
      const rojo = await material('PLA test · Rojo', MaterialType.FILAMENT, {
        parentId: fx.filamentId,
      });
      expect((await newColor('pla TEST ·  rojo', fx.filamentId).expect(409)).body).toMatchObject(
        taken('El filamento «PLA test» ya tiene un color llamado «PLA test · Rojo».', rojo),
      );
      expect(await prisma.material.count({ where: { parentId: fx.filamentId } })).toBe(1);
    });

    it('el mismo nombre de color en otro filamento se crea', async () => {
      await material('Rojo', MaterialType.FILAMENT, { parentId: fx.filamentId });
      const petg = await material('PETG test', MaterialType.FILAMENT);
      const res = await newColor('Rojo', petg.id).expect(201);
      expect(res.body).toMatchObject({ name: 'Rojo', parentId: petg.id });
    });

    it('editar uno con el nombre de otro color del mismo filamento responde 409, y dice si está desactivado', async () => {
      const rojo = await material('Rojo', MaterialType.FILAMENT, { parentId: fx.filamentId });
      const azul = await material('Azul', MaterialType.FILAMENT, { parentId: fx.filamentId });

      expect(
        (await patch(`/materials/${azul.id}`, { name: ' ROJO' }).expect(409)).body,
      ).toMatchObject(taken('El filamento «PLA test» ya tiene un color llamado «Rojo».', rojo));

      await prisma.material.update({ where: { id: rojo.id }, data: { isActive: false } });
      expect(
        (await patch(`/materials/${azul.id}`, { name: 'rojo' }).expect(409)).body,
      ).toMatchObject(
        taken(
          'El filamento «PLA test» ya tiene un color llamado «Rojo», que está desactivado: reactivalo o elegí otro nombre.',
          { ...rojo, isActive: false },
        ),
      );
      expect(await prisma.material.findUniqueOrThrow({ where: { id: azul.id } })).toMatchObject({
        name: 'Azul',
      });
    });
  });

  describe('un proveedor', () => {
    it('crear uno con el nombre de otro, aunque cambien mayúsculas y espacios, responde 409 con ese nombre', async () => {
      const existing = await prisma.supplier.findFirstOrThrow({
        where: { name: 'Proveedor test' },
      });
      expect(
        (await post('/suppliers', { name: ' proveedor   TEST ' }).expect(409)).body,
      ).toMatchObject(taken('Ya existe un proveedor llamado «Proveedor test».', existing));
      expect(await prisma.supplier.count()).toBe(1);
      expect(await prisma.auditLog.count()).toBe(0);
    });

    it('editar uno con el nombre de otro responde 409 con ese nombre; con el suyo, se guarda', async () => {
      const existing = await prisma.supplier.findFirstOrThrow({
        where: { name: 'Proveedor test' },
      });
      const sur = await prisma.supplier.create({ data: { name: 'Filamentos Sur' } });

      expect(
        (await patch(`/suppliers/${sur.id}`, { name: 'PROVEEDOR  test' }).expect(409)).body,
      ).toMatchObject(taken('Ya existe un proveedor llamado «Proveedor test».', existing));
      expect(await prisma.supplier.findUniqueOrThrow({ where: { id: sur.id } })).toMatchObject({
        name: 'Filamentos Sur',
      });

      const res = await patch(`/suppliers/${sur.id}`, { name: 'Filamentos SUR' }).expect(200);
      expect(res.body).toMatchObject({ id: sur.id, name: 'Filamentos SUR' });
    });

    it('si el que lo usa está desactivado, lo dice para que lo reactiven', async () => {
      const existing = await prisma.supplier.update({
        where: { id: (await prisma.supplier.findFirstOrThrow()).id },
        data: { isActive: false },
      });
      expect((await post('/suppliers', { name: 'proveedor test' }).expect(409)).body).toMatchObject(
        taken(
          'Ya existe un proveedor llamado «Proveedor test», que está desactivado: reactivalo en lugar de crear otro.',
          existing,
        ),
      );
    });
  });

  describe('si otro guarda el mismo nombre en el medio', () => {
    it('al crear un insumo lo frena el índice de la base, con el mismo 409', async () => {
      // La comprobación previa no lo ve (otro lo guardó justo después).
      jest.spyOn(app.get(MaterialsService), 'nameHolder').mockResolvedValueOnce(null);
      const res = await post('/materials', {
        name: 'anilla test',
        type: MaterialType.HARDWARE,
        unit: MaterialUnit.UNIT,
      }).expect(409);
      expect(res.body).toMatchObject(
        taken('Ya existe un insumo de tipo Hardware llamado «Anilla test».', {
          id: fx.materialId,
          name: 'Anilla test',
        }),
      );
      expect(await prisma.material.count()).toBe(2);
    });

    it('al editar un color o un proveedor, también', async () => {
      const rojo = await material('Rojo', MaterialType.FILAMENT, { parentId: fx.filamentId });
      const azul = await material('Azul', MaterialType.FILAMENT, { parentId: fx.filamentId });
      jest.spyOn(app.get(MaterialsService), 'nameHolder').mockResolvedValueOnce(null);
      expect(
        (await patch(`/materials/${azul.id}`, { name: 'ROJO' }).expect(409)).body,
      ).toMatchObject(taken('El filamento «PLA test» ya tiene un color llamado «Rojo».', rojo));

      const existing = await prisma.supplier.findFirstOrThrow({
        where: { name: 'Proveedor test' },
      });
      const sur = await prisma.supplier.create({ data: { name: 'Filamentos Sur' } });
      jest.spyOn(app.get(SuppliersService), 'nameHolder').mockResolvedValueOnce(null);
      expect(
        (await patch(`/suppliers/${sur.id}`, { name: 'proveedor test' }).expect(409)).body,
      ).toMatchObject(taken('Ya existe un proveedor llamado «Proveedor test».', existing));
      expect(await prisma.auditLog.count()).toBe(0);
    });
  });

  describe('la base', () => {
    const rejectsAsDuplicate = async (write: Promise<unknown>) => {
      const error = await write.then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
      expect((error as Prisma.PrismaClientKnownRequestError).code).toBe('P2002');
    };

    it('frena dos insumos de primer nivel del mismo tipo, dos colores del mismo filamento y dos proveedores con el mismo nombre', async () => {
      // Dos de primer nivel (parentId NULL) chocan: NULLS NOT DISTINCT.
      await rejectsAsDuplicate(material(' ANILLA  test', MaterialType.HARDWARE));
      await material('Rojo', MaterialType.FILAMENT, { parentId: fx.filamentId });
      await rejectsAsDuplicate(
        material('rojo ', MaterialType.FILAMENT, { parentId: fx.filamentId }),
      );
      await rejectsAsDuplicate(prisma.supplier.create({ data: { name: 'proveedor TEST' } }));

      // En otro tipo, en otro filamento o como color de su filamento, no.
      await material('Anilla test', MaterialType.OTHER);
      const petg = await material('PETG test', MaterialType.FILAMENT);
      await material('Rojo', MaterialType.FILAMENT, { parentId: petg.id });
      await material('PLA test', MaterialType.FILAMENT, { parentId: fx.filamentId });
      expect(await prisma.material.count()).toBe(7);
    });

    it('la migración lista los repetidos antes de crear los índices, y sin repetidos sigue', async () => {
      const sql = readFileSync(
        join(__dirname, '..', '..', '..', 'prisma', 'migrations', MIGRATION, 'migration.sql'),
        'utf8',
      );
      const check = sql.match(/^DO \$\$[\s\S]*?^\$\$;/m)?.[0];
      expect(check).toBeDefined();
      expect(sql.indexOf(check!)).toBeLessThan(sql.indexOf('CREATE UNIQUE INDEX'));

      const owner = new PrismaClient({ datasources: { db: { url: TEST_DATABASE_URL } } });
      try {
        // Sin repetidos (las fixtures), la comprobación no dice nada.
        await owner.$executeRawUnsafe(check!);

        // Una base de antes de la migración, con repetidos: se sacan los índices
        // en una transacción que se deshace al final.
        const failure = await owner
          .$transaction(async (tx) => {
            await tx.$executeRawUnsafe('DROP INDEX "materials_unique_normalized_name"');
            await tx.$executeRawUnsafe('DROP INDEX "suppliers_unique_normalized_name"');
            await tx.material.update({ where: { id: fx.materialId }, data: { isActive: false } });
            for (const [name, type] of [
              ['anilla  TEST', MaterialType.HARDWARE],
              ['Anilla test', MaterialType.PACKAGING],
            ] as const) {
              await tx.material.create({ data: { name, type, unit: MaterialUnit.UNIT } });
            }
            for (const name of ['Rojo', 'rojo ']) {
              await tx.material.create({
                data: {
                  name,
                  color: 'Rojo',
                  type: MaterialType.FILAMENT,
                  unit: MaterialUnit.KG,
                  parentId: fx.filamentId,
                },
              });
            }
            await tx.supplier.create({ data: { name: 'PROVEEDOR test' } });
            await tx.$executeRawUnsafe(check!);
          })
          .then(
            () => null,
            (e: unknown) => e,
          );

        expect(failure).toBeInstanceOf(Error);
        const lines = (failure as Error).message.split('\n');
        const line = (start: string) => lines.find((l) => l.startsWith(start)) ?? '';
        expect((failure as Error).message).toContain(
          'Hay insumos o proveedores que se llaman igual (sin contar mayúsculas ni espacios de más):',
        );
        expect(line('Insumos de tipo Hardware: ')).toContain('«Anilla test» (desactivado)');
        expect(line('Insumos de tipo Hardware: ')).toContain('«anilla  TEST»');
        expect(line('Colores del filamento «PLA test»: ')).toContain('«Rojo»');
        expect(line('Colores del filamento «PLA test»: ')).toContain('«rojo »');
        expect(line('Proveedores: ')).toContain('«Proveedor test»');
        expect(line('Proveedores: ')).toContain('«PROVEEDOR test»');
        // El mismo nombre en otro tipo no es un repetido.
        expect(lines.some((l) => l.startsWith('Insumos de tipo Packaging'))).toBe(false);
        expect((failure as Error).message).toContain(
          `prisma migrate resolve --rolled-back ${MIGRATION}`,
        );

        // La transacción se deshizo: los índices siguen y los repetidos no quedaron.
        const indexes = await owner.$queryRaw<Array<{ indexname: string }>>`
          SELECT indexname FROM pg_indexes
          WHERE indexname IN ('materials_unique_normalized_name', 'suppliers_unique_normalized_name')
          ORDER BY indexname`;
        expect(indexes.map((i) => i.indexname)).toEqual([
          'materials_unique_normalized_name',
          'suppliers_unique_normalized_name',
        ]);
        expect(await prisma.material.count()).toBe(2);
      } finally {
        await owner.$disconnect();
      }
    });
  });
});
