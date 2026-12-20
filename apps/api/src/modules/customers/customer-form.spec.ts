import { CustomerType } from '@prisma/client';
import {
  CUSTOMER_TYPES,
  customerFormValues,
  customerSaveBody,
  type CustomerFormSource,
} from '@tienda3d/shared';

/**
 * F27·5: lo que la ficha de un cliente del panel manda al guardar. Las funciones
 * viven en `@tienda3d/shared` porque las usa el panel, que no tiene runner de
 * tests: se prueban acá. Antes la ficha arrancaba con las notas vacías y
 * guardar las borraba, y el selector "Tipo" no ofrecía "Estándar".
 */
describe('la ficha del cliente', () => {
  const mayorista: CustomerFormSource = {
    name: 'Regalería Sur',
    type: 'WHOLESALE',
    email: 'compras@regaleria.example.com',
    phone: '261 555 0101',
    taxId: '30-71234567-8',
    notes: 'Paga a 30 días. Retira los jueves.',
    isActive: true,
    hasPortalAccess: true,
    skipChannelCommission: false,
    skipMarketing: true,
    skipRegime: false,
    skipReinvestment: true,
  };

  /** Los campos que la ficha puede mandar: los que muestra. */
  const FORM_KEYS = [
    'email',
    'hasPortalAccess',
    'isActive',
    'name',
    'notes',
    'phone',
    'skipChannelCommission',
    'skipMarketing',
    'skipRegime',
    'skipReinvestment',
    'taxId',
    'type',
  ];

  it('guardar sin tocar nada manda lo que tiene el cliente, notas incluidas', () => {
    const body = customerSaveBody(customerFormValues(mayorista), { canStoreCatalog: true });
    expect(body).toEqual(mayorista);
  });

  it('las notas se editan y, vacías, se borran', () => {
    const values = customerFormValues(mayorista);
    expect(values.notes).toBe('Paga a 30 días. Retira los jueves.');

    const edited = { ...values, notes: '  Paga a 60 días.\nRetira los viernes.  ' };
    expect(customerSaveBody(edited, { canStoreCatalog: false }).notes).toBe(
      'Paga a 60 días.\nRetira los viernes.',
    );
    expect(customerSaveBody({ ...values, notes: '   ' }, { canStoreCatalog: false }).notes).toBe(
      null,
    );
  });

  it('un cliente sin notas no recibe unas vacías', () => {
    const values = customerFormValues({ ...mayorista, notes: null, email: null, phone: null });
    expect(customerSaveBody(values, { canStoreCatalog: false })).toMatchObject({
      notes: null,
      email: null,
      phone: null,
    });
  });

  it('sin "Habilitar el catálogo en la tienda" no manda la casilla, ni nunca costos', () => {
    const sinPermiso = customerSaveBody(customerFormValues(mayorista), { canStoreCatalog: false });
    expect(sinPermiso).not.toHaveProperty('hasPortalAccess');
    expect(Object.keys(sinPermiso).sort()).toEqual(
      FORM_KEYS.filter((k) => k !== 'hasPortalAccess'),
    );

    // El markup propio de un cliente especial pide "Ver costos y márgenes" (F25·8):
    // la ficha no lo manda nunca, aunque llegue con el cliente.
    const especial = { ...mayorista, type: 'SPECIAL' as const, customMarkupPct: 80 };
    const conPermiso = customerSaveBody(customerFormValues(especial), { canStoreCatalog: true });
    expect(Object.keys(conPermiso).sort()).toEqual(FORM_KEYS);
  });

  it('un cliente estándar de la tienda se ve como estándar y pasa a mayorista', () => {
    const deLaTienda: CustomerFormSource = {
      ...mayorista,
      name: 'Ana Prueba',
      type: 'STANDARD',
      notes: null,
      hasPortalAccess: false,
      skipMarketing: false,
      skipReinvestment: false,
    };
    const values = customerFormValues(deLaTienda);
    expect(values.type).toBe('STANDARD');
    expect(CUSTOMER_TYPES).toContain('STANDARD');

    const body = customerSaveBody({ ...values, type: 'WHOLESALE' }, { canStoreCatalog: false });
    expect(body.type).toBe('WHOLESALE');
    expect(body.name).toBe('Ana Prueba');
  });

  it('el selector "Tipo" ofrece todos los tipos de la API, y el alta arranca como mayorista', () => {
    expect([...CUSTOMER_TYPES].sort()).toEqual(Object.values(CustomerType).sort());
    expect(customerFormValues(null)).toMatchObject({
      type: 'WHOLESALE',
      notes: '',
      isActive: true,
      hasPortalAccess: false,
    });
  });
});
