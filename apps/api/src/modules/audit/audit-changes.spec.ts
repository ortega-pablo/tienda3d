/**
 * F27·8: el antes y el después de una edición llevan solo lo que cambió, más lo
 * que dice qué es (el nombre), y una edición sin cambios no se registra.
 */
import { auditChanges } from './audit-changes';

describe('auditChanges', () => {
  it('deja solo las claves que cambiaron', () => {
    expect(
      auditChanges(
        { name: 'Bazar Sur', phone: '11', notes: null, isActive: true },
        { name: 'Bazar Sur', phone: '22', notes: 'Paga a 30 días', isActive: true },
      ),
    ).toEqual({
      before: { phone: '11', notes: null },
      after: { phone: '22', notes: 'Paga a 30 días' },
    });
  });

  it('suma lo que identifica, en los dos lados y primero', () => {
    const changes = auditChanges(
      { phone: '11', name: 'Bazar Sur' },
      { phone: '22', name: 'Bazar Sur' },
      ['name'],
    );
    expect(changes).toEqual({
      before: { name: 'Bazar Sur', phone: '11' },
      after: { name: 'Bazar Sur', phone: '22' },
    });
    expect(Object.keys(changes!.after)).toEqual(['name', 'phone']);
  });

  it('sin cambios, aunque esté lo que identifica, devuelve null', () => {
    expect(
      auditChanges({ name: 'Bazar Sur', phone: '11' }, { name: 'Bazar Sur', phone: '11' }, [
        'name',
      ]),
    ).toBeNull();
  });

  it('una lista cuenta entera, y una clave que falta vale null', () => {
    expect(
      auditChanges(
        { pieces: [{ name: 'Cuerpo', grams: 50 }] },
        {
          pieces: [
            { name: 'Cuerpo', grams: 50 },
            { name: 'Tapa', grams: 10 },
          ],
          color: 'Rojo',
        },
      ),
    ).toEqual({
      before: { pieces: [{ name: 'Cuerpo', grams: 50 }], color: null },
      after: {
        pieces: [
          { name: 'Cuerpo', grams: 50 },
          { name: 'Tapa', grams: 10 },
        ],
        color: 'Rojo',
      },
    });
  });

  it('una clave de identidad que no está en ninguna foto no aparece', () => {
    expect(auditChanges({ phone: '11' }, { phone: '22' }, ['name'])).toEqual({
      before: { phone: '11' },
      after: { phone: '22' },
    });
  });
});
