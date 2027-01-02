/**
 * Un sustantivo en singular y en plural: el castellano no se deja armar el
 * plural sumando una "s" ("canal" → "canales", "cotización" → "cotizaciones").
 */
export interface CountNoun {
  one: string;
  other: string;
}

/**
 * Lo que cuentan los títulos de los listados del panel (F27·21): con un
 * elemento, "1 insumo" y no "1 insumos".
 */
export const LIST_NOUNS = {
  channels: { one: 'canal', other: 'canales' },
  materials: { one: 'insumo', other: 'insumos' },
  quotes: { one: 'cotización', other: 'cotizaciones' },
  users: { one: 'usuario', other: 'usuarios' },
  orders: { one: 'pedido', other: 'pedidos' },
  requests: { one: 'solicitud', other: 'solicitudes' },
  categories: { one: 'categoría', other: 'categorías' },
  publications: { one: 'publicación', other: 'publicaciones' },
  suppliers: { one: 'proveedor', other: 'proveedores' },
} as const satisfies Record<string, CountNoun>;

const COUNT_FORMAT = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 });

/**
 * "1 canal", "0 canales", "1.250 cotizaciones": el número, con el punto de los
 * miles, y el sustantivo en singular solo con uno.
 */
export function countLabel(count: number, noun: CountNoun): string {
  return `${COUNT_FORMAT.format(count)} ${count === 1 ? noun.one : noun.other}`;
}
