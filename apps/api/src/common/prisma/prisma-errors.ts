import { NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

/** El registro que se quería cambiar o borrar no existe: el P2025 de Prisma. */
export function isRecordNotFound(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025';
}

/** Un índice único de la base frenó la escritura: el P2002 de Prisma. */
export function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/**
 * Para el `.catch` de un borrado: si el registro no existe, 404 con el mensaje
 * de la entidad ("Insumo inexistente"); cualquier otro error sigue con su
 * motivo, que traduce el filtro global (una referencia que lo frena, P2003, es
 * un 409). Antes cualquier error salía como "inexistente" (F27·14).
 */
export function notFoundIfMissing(message: string): (error: unknown) => never {
  return (error) => {
    if (isRecordNotFound(error)) throw new NotFoundException(message);
    throw error;
  };
}
