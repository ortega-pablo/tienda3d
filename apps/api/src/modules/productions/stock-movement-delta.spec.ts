import { stockMovementDelta } from '@tienda3d/shared';

/**
 * F27·3: el historial de stock del panel y el CSV de movimientos muestran cuánto
 * cambió el stock, con su signo. `stockMovementDelta` vive en `@tienda3d/shared`
 * porque la usa el panel, que no tiene runner de tests: se prueba acá.
 */
describe('stockMovementDelta', () => {
  it('un ajuste conserva su signo: el que resta queda negativo', () => {
    expect(stockMovementDelta('ADJUSTMENT', -3)).toBe(-3);
    expect(stockMovementDelta('ADJUSTMENT', 5)).toBe(5);
  });

  it('un consumo de producción y un desperdicio restan aunque se guarden en positivo', () => {
    expect(stockMovementDelta('OUT', 6)).toBe(-6);
    expect(stockMovementDelta('WASTE', 0.25)).toBe(-0.25);
  });

  it('un ingreso suma', () => {
    expect(stockMovementDelta('IN', 20)).toBe(20);
  });
});
