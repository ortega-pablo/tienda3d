import { combineItemPreviews, type QuoteItemPreviewDto } from '@tienda3d/shared';

/**
 * F27·2: la cotización a medida pide el precio de cada grupo a
 * `/quotes/preview-item` y muestra la suma antes de guardar. `combineItemPreviews`
 * vive en `@tienda3d/shared` porque la usa el panel, que no tiene runner de
 * tests: se prueba acá. Antes la suma se quedaba con los montos y perdía las
 * advertencias y las tandas.
 */
describe('combineItemPreviews', () => {
  const preview = (over: Partial<QuoteItemPreviewDto> = {}): QuoteItemPreviewDto => ({
    unitCost: 1000,
    unitPrice: 2000,
    unitProfit: 800,
    lineTotal: 4000,
    designSurcharge: 0,
    warnings: [],
    ...over,
  });

  it('un grupo con una advertencia la conserva', () => {
    const sinPrecio = 'Filamento "PLA rojo" no tiene precio vigente.';
    expect(combineItemPreviews([preview({ warnings: [sinPrecio] })])).toEqual(
      preview({ warnings: [sinPrecio] }),
    );
  });

  it('37 llaveros conservan las 7 tandas de 5 y los 2 sueltos', () => {
    const keychain = {
      batchSize: 5,
      batches: 7,
      loose: 2,
      scaleLabel: '25-49',
      batchPrice: 9000,
      individualPrice: 2500,
    };
    const lote = preview({ lineTotal: 7 * 9000 + 2 * 2500, keychain });
    const combined = combineItemPreviews([lote]);
    expect(combined.keychain).toEqual(keychain);
    expect(combined.lineTotal).toBe(68_000);
  });

  it('varios grupos suman los montos y juntan las advertencias sin repetirlas', () => {
    const maquina = 'No hay máquina activa configurada — la hora-máquina es 0.';
    const insumo = 'Insumo "Anilla" no tiene precio vigente.';
    const combined = combineItemPreviews([
      preview({ warnings: [maquina] }),
      preview({ lineTotal: 1500, designSurcharge: 12_600, warnings: [maquina, insumo] }),
      preview({ warnings: [] }),
    ]);
    expect(combined).toEqual({
      unitCost: 3000,
      unitPrice: 6000,
      unitProfit: 2400,
      lineTotal: 9500,
      designSurcharge: 12_600,
      warnings: [maquina, insumo],
    });
  });

  it('las tandas no se suman entre renglones', () => {
    const keychain = {
      batchSize: 5,
      batches: 1,
      loose: 0,
      scaleLabel: '5-24',
      batchPrice: 9000,
      individualPrice: 2500,
    };
    expect(combineItemPreviews([preview({ keychain }), preview()])).not.toHaveProperty('keychain');
  });

  it('sin "Ver costos y márgenes" no hay costo ni ganancia en el total (F25·7)', () => {
    const sinMargenes = { ...preview(), unitCost: undefined, unitProfit: undefined };
    const total = combineItemPreviews([preview(), sinMargenes]);
    expect(total).not.toHaveProperty('unitCost');
    expect(total).not.toHaveProperty('unitProfit');
    expect(total.unitPrice).toBe(preview().unitPrice * 2);
  });

  it('sin grupos da todo en cero', () => {
    expect(combineItemPreviews([])).toEqual({
      unitCost: 0,
      unitPrice: 0,
      unitProfit: 0,
      lineTotal: 0,
      designSurcharge: 0,
      warnings: [],
    });
  });
});
