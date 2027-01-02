/**
 * Dos insumos del mismo tipo, dos colores del mismo filamento o dos proveedores
 * no pueden llamarse igual, sin contar mayúsculas ni espacios de más (F27·19,
 * D64). Crear o editar con un nombre que ya usa otro responde 409 con este
 * motivo, el campo y quién lo usa, para que el panel muestre el mensaje en el
 * campo del nombre en lugar de un aviso suelto.
 */
export const NAME_TAKEN = 'NAME_TAKEN';

/** El `details` del 409 de un nombre repetido. */
export interface NameTakenDetails {
  reason: typeof NAME_TAKEN;
  field: 'name';
  /** El que ya usa el nombre: si está desactivado, conviene reactivarlo. */
  takenBy: { id: string; name: string; isActive: boolean };
}

/** Si el detalle de un error de la API es el de un nombre repetido. */
export function isNameTaken(details: unknown): details is NameTakenDetails {
  return (
    typeof details === 'object' &&
    details !== null &&
    (details as { reason?: unknown }).reason === NAME_TAKEN
  );
}
