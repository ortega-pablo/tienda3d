import { countLabel, LIST_NOUNS } from '@tienda3d/shared';

/**
 * F27·21: los títulos de los listados del panel cuentan lo que muestran con
 * `countLabel`, que vive en `@tienda3d/shared` porque la usa el panel, que no
 * tiene runner de tests: se prueba acá. Antes un listado con un elemento decía
 * "1 insumos".
 */
describe('countLabel', () => {
  it.each([
    ['canales', LIST_NOUNS.channels, '1 canal', '2 canales'],
    ['insumos', LIST_NOUNS.materials, '1 insumo', '2 insumos'],
    ['cotizaciones', LIST_NOUNS.quotes, '1 cotización', '2 cotizaciones'],
    ['usuarios', LIST_NOUNS.users, '1 usuario', '2 usuarios'],
    ['pedidos', LIST_NOUNS.orders, '1 pedido', '2 pedidos'],
    ['solicitudes', LIST_NOUNS.requests, '1 solicitud', '2 solicitudes'],
    ['categorías', LIST_NOUNS.categories, '1 categoría', '2 categorías'],
    ['publicaciones', LIST_NOUNS.publications, '1 publicación', '2 publicaciones'],
    // El de proveedores lo había corregido a mano F27·18; ahora usa el mismo helper.
    ['proveedores', LIST_NOUNS.suppliers, '1 proveedor', '2 proveedores'],
  ])('el título de %s va en singular solo con uno', (_titulo, noun, one, two) => {
    expect(countLabel(1, noun)).toBe(one);
    expect(countLabel(2, noun)).toBe(two);
    expect(countLabel(0, noun)).toBe(`0 ${noun.other}`);
  });

  it('cubre los ocho títulos de la tarea y el de proveedores', () => {
    expect(Object.keys(LIST_NOUNS).sort()).toEqual(
      [
        'categories',
        'channels',
        'materials',
        'orders',
        'publications',
        'quotes',
        'requests',
        'suppliers',
        'users',
      ].sort(),
    );
  });

  it('separa los miles con punto, como el resto del panel', () => {
    expect(countLabel(1250, LIST_NOUNS.quotes)).toBe('1.250 cotizaciones');
  });
});
