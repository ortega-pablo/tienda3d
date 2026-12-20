/**
 * Cómo era algo en un momento, para el "antes" o el "después" de la auditoría
 * (F27·8): solo valores que van a JSON tal cual (texto, números, booleanos,
 * `null`, listas y objetos de esos; las fechas, en ISO). Nunca contraseñas,
 * hashes, tokens ni secretos.
 */
export type AuditSnapshot = Record<string, unknown>;

/**
 * Lo que cambió entre dos fotos de lo mismo: el "antes" y el "después" con solo
 * las claves cuyo valor es distinto (una lista cuenta entera: si cambió un
 * elemento, van las dos listas). Una clave que falta en una de las fotos vale
 * `null`.
 *
 * `identity` son las claves que dicen qué es lo que cambió (el nombre de un
 * cliente, el insumo y el proveedor de un precio): van siempre, en los dos
 * lados, para que la entrada se entienda sin buscar el id. Con el mismo valor
 * en el antes y el después, se lee que no cambiaron.
 *
 * Si no cambió nada más que eso devuelve `null`, y quien llama no registra
 * nada, como los parámetros que se guardan con el mismo valor.
 */
export function auditChanges(
  before: AuditSnapshot,
  after: AuditSnapshot,
  identity: readonly string[] = [],
): { before: AuditSnapshot; after: AuditSnapshot } | null {
  const changedBefore: AuditSnapshot = {};
  const changedAfter: AuditSnapshot = {};
  let changed = false;
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  // Primero las que identifican, para que se lean antes que el cambio.
  const ordered = [...identity.filter((key) => keys.has(key)), ...keys];
  for (const key of new Set(ordered)) {
    const was = before[key] ?? null;
    const is = after[key] ?? null;
    const same = JSON.stringify(was) === JSON.stringify(is);
    if (same && !identity.includes(key)) continue;
    changed ||= !same;
    changedBefore[key] = was;
    changedAfter[key] = is;
  }
  return changed ? { before: changedBefore, after: changedAfter } : null;
}
