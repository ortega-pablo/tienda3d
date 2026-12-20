/**
 * F27·8 con F25·8: la auditoría no muestra lo que esconden las pantallas de
 * cada cosa. Sin "Ver costos y márgenes" no salen los costos ni los markups;
 * sin `parameter:write`, las notas internas de un producto.
 */
import type { AuditLogDto } from '@tienda3d/shared';
import { MARGINS_PERMISSION } from '@/common/decorators/permissions.decorator';
import { auditLogForViewer } from './audit-visibility';

const entry = (
  entity: string,
  before: unknown,
  after: unknown,
  entityId = 'id-1',
): AuditLogDto<Date> => ({
  id: 'log-1',
  actorId: 'user-1',
  actorName: 'Ana',
  entity,
  entityId,
  action: 'update',
  before,
  after,
  redacted: false,
  at: new Date('2026-12-20T12:00:00Z'),
});

describe('auditLogForViewer', () => {
  it('sin el permiso, un precio de insumo sale sin antes ni después', () => {
    const log = entry('SupplierMaterial', { price: 20_000 }, { price: 25_000 });
    expect(auditLogForViewer(log, ['audit:read'])).toMatchObject({
      before: null,
      after: null,
      redacted: true,
      entity: 'SupplierMaterial',
      actorName: 'Ana',
    });
    expect(auditLogForViewer(log, ['audit:read', MARGINS_PERMISSION])).toEqual(log);
  });

  it('saca el recargo de un insumo y el markup de un cliente especial, y deja lo demás', () => {
    expect(
      auditLogForViewer(
        entry(
          'Material',
          { name: 'PLA', wastePct: 5, replenishmentMarkupPct: 15 },
          { name: 'PLA', wastePct: 2, replenishmentMarkupPct: 20 },
        ),
        [],
      ),
    ).toMatchObject({
      before: { name: 'PLA', wastePct: 5 },
      after: { name: 'PLA', wastePct: 2 },
      redacted: true,
    });
    const override = auditLogForViewer(
      entry('CustomerProduct', null, { customer: 'Estudio', customMarkupPct: 35, notes: 'Logo' }),
      [],
    );
    expect(override).toMatchObject({ before: null, after: { customer: 'Estudio', notes: 'Logo' } });
    expect(override.after).not.toHaveProperty('customMarkupPct');
  });

  it('un cambio de insumo sin costos no se marca', () => {
    expect(
      auditLogForViewer(entry('Material', { minStock: 1 }, { minStock: 2 }), []),
    ).toMatchObject({
      after: { minStock: 2 },
      redacted: false,
    });
  });

  it('un parámetro de costo se esconde; uno que no lo es, no', () => {
    expect(
      auditLogForViewer(
        entry('GlobalParam', { value: '5000' }, { value: '5500' }, 'labor_hour_cost'),
        [],
      ),
    ).toMatchObject({
      before: null,
      after: null,
      redacted: true,
    });
    expect(
      auditLogForViewer(
        entry('GlobalParam', { value: '50' }, { value: '100' }, 'price_rounding_step'),
        [],
      ),
    ).toMatchObject({
      after: { value: '100' },
      redacted: false,
    });
  });

  it('las escalas de una categoría y de los llaveros son markups', () => {
    for (const entity of ['CategoryPriceTier', 'KeychainScaleTier']) {
      expect(
        auditLogForViewer(entry(entity, { markupPct: 60 }, { markupPct: 70 }), []),
      ).toMatchObject({
        before: null,
        after: null,
        redacted: true,
      });
    }
  });

  it('las notas de un producto, solo con parameter:write; los costos no las tapan', () => {
    const log = entry(
      'Product',
      { name: 'Maceta', notes: null },
      { name: 'Maceta', notes: 'Molde' },
    );
    expect(auditLogForViewer(log, [MARGINS_PERMISSION])).toMatchObject({
      before: { name: 'Maceta' },
      after: { name: 'Maceta' },
      redacted: true,
    });
    expect(auditLogForViewer(log, ['parameter:write'])).toEqual(log);
  });

  it('lo que no tiene costos sale entero', () => {
    const log = entry('Customer', { phone: '11' }, { phone: '22' });
    expect(auditLogForViewer(log, [])).toEqual(log);
  });
});
