import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { NAME_TAKEN, type NameTakenDetails } from '@tienda3d/shared';
import { isUniqueViolation } from './prisma-errors';

/** El insumo o el proveedor que ya usa un nombre. */
export type NameHolder = NameTakenDetails['takenBy'];

/**
 * El nombre como lo comparan los índices únicos de la migración
 * `20270101000000_nombres_unicos` (F27·19, D64): sin mayúsculas, con los
 * espacios de más colapsados y sin los de las puntas. Tiene que ser la misma
 * expresión que la de los índices, para que la búsqueda encuentre lo mismo que
 * la base frenaría. `value` es la columna (`Prisma.raw('"name"')`) o el nombre
 * que se quiere guardar (`Prisma.sql\`${name}\``).
 */
export function normalizedName(value: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`lower(btrim(regexp_replace(${value}::text, '\\s+', ' ', 'g')))`;
}

/**
 * El mensaje del 409: empieza con quién ya usa el nombre ("Ya existe un
 * proveedor llamado «Filamentos Sur»") y, si está desactivado, lo dice, para
 * que lo reactiven en lugar de crear otro.
 */
export function nameTakenMessage(
  sentence: string,
  holder: NameHolder,
  action: 'create' | 'edit',
): string {
  if (holder.isActive) return `${sentence}.`;
  const next =
    action === 'create' ? 'reactivalo en lugar de crear otro' : 'reactivalo o elegí otro nombre';
  return `${sentence}, que está desactivado: ${next}.`;
}

/** El 409 de un nombre que ya usa otro, con el detalle que lee el panel. */
export function nameTaken(message: string, takenBy: NameHolder): ConflictException {
  const details: NameTakenDetails = { reason: NAME_TAKEN, field: 'name', takenBy };
  return new ConflictException({ message, ...details });
}

/**
 * Para el `.catch` de un alta o una edición: si otro guardó el mismo nombre
 * entre la comprobación y la escritura, el índice único la frena (P2002) y
 * `check` vuelve a buscar y lanza el mismo 409 que la comprobación previa. Si
 * el P2002 era de otro índice (un SKU), o es otro error, sigue con su motivo.
 */
export function nameTakenIfRace(check: () => Promise<void>): (error: unknown) => Promise<never> {
  return async (error) => {
    if (isUniqueViolation(error)) await check();
    throw error;
  };
}
