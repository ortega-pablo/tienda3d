import { isValidityOver, quoteValidUntil } from './quote-validity';

/** F27·7 (D40): cuándo se cumple la validez de una cotización. */
describe('isValidityOver', () => {
  // "Válida hasta" el lunes 11/01/2027: se guarda al mediodía de Argentina.
  const validUntil = new Date('2027-01-11T15:00:00Z');

  it('el último día vale entero, de 00:00 a 23:59 de Argentina', () => {
    expect(isValidityOver(validUntil, new Date('2027-01-11T03:00:00Z'))).toBe(false);
    expect(isValidityOver(validUntil, new Date('2027-01-12T02:59:00Z'))).toBe(false);
  });

  it('deja de valer a las 00:00 de Argentina del día siguiente', () => {
    expect(isValidityOver(validUntil, new Date('2027-01-12T03:00:00Z'))).toBe(true);
    expect(isValidityOver(validUntil, new Date('2027-02-01T12:00:00Z'))).toBe(true);
  });

  it('cuenta el día de Argentina de la fecha guardada, no su hora', () => {
    // Las 23:00 del 11/01 en Argentina ya son el 12/01 en UTC: vale todo el 11.
    const late = new Date('2027-01-12T02:00:00Z');
    expect(isValidityOver(late, new Date('2027-01-12T02:30:00Z'))).toBe(false);
    expect(isValidityOver(late, new Date('2027-01-12T03:00:00Z'))).toBe(true);
  });

  it('sin fecha no vence', () => {
    expect(isValidityOver(null, new Date('2099-01-01T12:00:00Z'))).toBe(false);
  });
});

describe('quoteValidUntil', () => {
  it('da 15 días hábiles desde el día en que se emite o se reenvía', () => {
    // Lunes 11/01/2027 → lunes 01/02/2027, al mediodía de Argentina.
    expect(quoteValidUntil(new Date('2027-01-11T13:00:00Z')).toISOString()).toBe(
      '2027-02-01T15:00:00.000Z',
    );
  });
});
