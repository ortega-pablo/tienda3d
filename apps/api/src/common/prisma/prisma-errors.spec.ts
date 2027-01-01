import { NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { isRecordNotFound, notFoundIfMissing } from './prisma-errors';

const prismaError = (code: string) =>
  new Prisma.PrismaClientKnownRequestError(`Error ${code}`, {
    code,
    clientVersion: Prisma.prismaVersion.client,
  });

/**
 * F27·14: el `.catch` de un borrado da 404 solo si el registro no existe. El
 * recorrido por HTTP está en `modules/materials/removal-recalc.int-spec.ts`.
 */
describe('notFoundIfMissing', () => {
  const caught = (error: unknown): unknown => {
    try {
      notFoundIfMissing('Insumo inexistente')(error);
    } catch (thrown) {
      return thrown;
    }
    throw new Error('no lanzó nada');
  };

  it('si no existe (P2025), 404 con el mensaje de la entidad', () => {
    const thrown = caught(prismaError('P2025'));
    expect(thrown).toBeInstanceOf(NotFoundException);
    expect((thrown as NotFoundException).message).toBe('Insumo inexistente');
  });

  it('una referencia que lo frena (P2003) sigue como está, para el 409 del filtro global', () => {
    const error = prismaError('P2003');
    expect(caught(error)).toBe(error);
  });

  it('cualquier otro error sigue como está', () => {
    const error = new Error('se cortó la conexión');
    expect(caught(error)).toBe(error);
    expect(caught('raro')).toBe('raro');
  });

  it('isRecordNotFound reconoce solo el P2025 de Prisma', () => {
    expect(isRecordNotFound(prismaError('P2025'))).toBe(true);
    expect(isRecordNotFound(prismaError('P2003'))).toBe(false);
    expect(isRecordNotFound(Object.assign(new Error('x'), { code: 'P2025' }))).toBe(false);
  });
});
