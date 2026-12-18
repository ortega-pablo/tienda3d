import { formatMoney, formatNumber } from '@/lib/format';
import type { QuoteItemPricingBreakdown } from './quote-actions';

type Breakdown = QuoteItemPricingBreakdown;
type KeychainBreakdown = NonNullable<Breakdown['keychain']>;

/**
 * Panel colapsable con el desglose de cálculo de un ítem (costo Logic C v3 +
 * precio: markup, comisión, régimen, ganancia y margen). Solo se renderiza con
 * "Ver costos y márgenes" (la API lo gatea con el mismo permiso) y cuando hay
 * snapshot. Server component: usa `<details>` nativo, sin JS de cliente.
 *
 * Un llavero personalizado (F24·1) trae las dos bases: la tanda y el llavero
 * individual. El cliente ve un solo renglón; acá se ve de dónde sale su total.
 */
export function QuoteItemBreakdown({ breakdown }: { breakdown: Breakdown }) {
  return (
    <details className="group rounded-md border bg-muted/20">
      <summary className="cursor-pointer select-none px-3 py-2 text-xs font-medium text-muted-foreground marker:content-[''] hover:text-foreground">
        <span className="inline-flex items-center gap-1">
          <span className="transition-transform group-open:rotate-90">▸</span>
          Ver desglose del cálculo
        </span>
      </summary>
      {breakdown.keychain ? (
        <div className="space-y-4 border-t px-3 py-3">
          <KeychainLot keychain={breakdown.keychain} />
          {breakdown.keychain.batch && (
            <BaseSection
              title={`Tanda de ${breakdown.keychain.batchSize} llaveros · escala ${breakdown.keychain.scaleLabel}`}
              unit="por tanda"
              cost={breakdown.keychain.batch.cost}
              price={breakdown.keychain.batch.price}
            />
          )}
          <BaseSection
            title="Llavero suelto · escala 1-4"
            unit="por llavero"
            cost={breakdown.keychain.individual.cost}
            price={breakdown.keychain.individual.price}
          />
          <ContextNotes context={breakdown.context} />
        </div>
      ) : (
        <div className="grid gap-4 border-t px-3 py-3 sm:grid-cols-2">
          <CostPanel cost={breakdown.cost} context={breakdown.context} unit="por unidad" />
          <div>
            <PricePanel price={breakdown.price} />
            <ContextNotes context={breakdown.context} />
          </div>
        </div>
      )}
    </details>
  );
}

/** Cuántas tandas y sueltos lleva el pedido, a qué precio cada uno y el total. */
function KeychainLot({ keychain }: { keychain: KeychainBreakdown }) {
  const batchesTotal = keychain.batches * (keychain.batchPrice ?? 0);
  const looseTotal = keychain.loose * keychain.individualPrice;
  return (
    <div className="rounded-md border bg-background/60 px-2.5 py-2">
      <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
        Tandas y sueltos
      </div>
      <dl className="space-y-0.5 text-sm">
        {keychain.batches > 0 && (
          <Row
            label={`${keychain.batches} ${keychain.batches === 1 ? 'tanda' : 'tandas'} de ${keychain.batchSize} × ${formatMoney(keychain.batchPrice ?? 0)}`}
            sub={`escala ${keychain.scaleLabel} · markup ${formatNumber(keychain.scaleMarkupPct)}%`}
            value={batchesTotal}
          />
        )}
        {keychain.loose > 0 && (
          <Row
            label={`${keychain.loose} ${keychain.loose === 1 ? 'suelto' : 'sueltos'} × ${formatMoney(keychain.individualPrice)}`}
            sub={`precio individual · markup ${formatNumber(keychain.individualMarkupPct)}%`}
            value={looseTotal}
          />
        )}
        <Divider />
        <Row
          label={`${keychain.batches * keychain.batchSize + keychain.loose} llaveros`}
          sub="sin el cargo de diseño"
          value={batchesTotal + looseTotal}
          bold
        />
      </dl>
    </div>
  );
}

/** Costo y precio de una de las bases del llavero. */
function BaseSection({
  title,
  unit,
  cost,
  price,
}: {
  title: string;
  unit: string;
  cost: Breakdown['cost'];
  price: Breakdown['price'];
}) {
  return (
    <section>
      <div className="mb-2 text-xs font-semibold">{title}</div>
      <div className="grid gap-4 sm:grid-cols-2">
        <CostPanel cost={cost} unit={unit} />
        <PricePanel price={price} unit={unit} />
      </div>
    </section>
  );
}

function CostPanel({
  cost,
  context,
  unit,
}: {
  cost: Breakdown['cost'];
  context?: Breakdown['context'];
  unit: string;
}) {
  const otherWithReab = cost.materials.totalWithReplenishment;
  // Ficha técnica: gramos y tiempo de impresión de la base (las cotizaciones de
  // llaveros anteriores a F24 guardaban la tanda ya dividida por llavero).
  const pieces = cost.filament.items ?? [];
  const totalGrams = pieces.reduce((acc, p) => acc + p.grams, 0);
  const totalMinutes = cost.filament.totalMinutes;

  return (
    <div>
      <div className="mb-2 rounded-md border bg-background/60 px-2.5 py-2">
        <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          Ficha técnica ({unit})
        </div>
        <div className="flex items-center justify-between gap-2 text-sm">
          <span className="text-muted-foreground">Gramos de filamento</span>
          <span className="font-mono font-medium">{formatNumber(totalGrams, 2)} g</span>
        </div>
        <div className="flex items-center justify-between gap-2 text-sm">
          <span className="text-muted-foreground">Tiempo de impresión</span>
          <span className="font-mono font-medium">{formatMinutes(totalMinutes)}</span>
        </div>
        {pieces.length > 1 && (
          <div className="mt-1.5 space-y-0.5 border-t pt-1.5">
            {pieces.map((p, idx) => (
              <div
                key={`${p.pieceName}-${idx}`}
                className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground"
              >
                <span className="truncate">{p.pieceName}</span>
                <span className="whitespace-nowrap font-mono">
                  {formatNumber(p.grams, 2)} g · {formatMinutes(p.printMinutes)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
        Costo {unit} (Logic C v3)
      </div>
      <dl className="space-y-0.5 text-sm">
        <Row
          label="Filamento"
          value={cost.filament.totalWithReplenishment}
          sub={
            cost.filament.replenishment > 0
              ? `${formatNumber(cost.filament.totalMinutes, 0)} min · incl. ${formatMoney(cost.filament.replenishment)} reab.`
              : `${formatNumber(cost.filament.totalMinutes, 0)} min`
          }
        />
        <Row
          label="Hora-máquina"
          value={cost.machine.total}
          sub={`${formatMoney(cost.machine.perHour)}/h`}
        />
        <Row
          label="Mano de obra"
          value={cost.labor.total}
          sub={
            cost.labor.markupAmount > 0
              ? `${formatNumber(cost.labor.minutes, 0)} min · incl. ${formatMoney(cost.labor.markupAmount)} recargo`
              : `${formatNumber(cost.labor.minutes, 0)} min`
          }
        />
        {cost.marketing.perUnit > 0 && <Row label="Marketing" value={cost.marketing.perUnit} />}
        <Row label="+ Contingencia" value={cost.contingency} muted />
        <Row label="+ Reinversión" value={cost.reinvestment} muted />
        <Divider />
        <Row label="Precio de fabricación" value={cost.fabricationPrice} bold />
        {context?.customerAdjusted && context.fabricationPriceUsed != null && (
          <Row
            label="Fabricación usada (cliente)"
            value={context.fabricationPriceUsed}
            sub="recombinado por flags del cliente"
          />
        )}
        {otherWithReab > 0 && (
          <>
            <Divider />
            <Row label="Otros insumos (post-profit)" value={otherWithReab} />
          </>
        )}
        <Divider />
        <Row label="Costo total" value={cost.totalCost} bold />
      </dl>
    </div>
  );
}

function PricePanel({ price, unit }: { price: Breakdown['price']; unit?: string }) {
  return (
    <div>
      <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
        Precio y ganancia{unit ? ` ${unit}` : ''}
      </div>
      {price ? (
        <dl className="space-y-0.5 text-sm">
          <RowPct label="Markup aplicado" value={price.markupPct} />
          <RowPct label="Comisión de canal" value={price.commissionPct} />
          <RowPct label="Régimen / impuestos" value={price.taxBurdenPct} muted />
          <Divider />
          <Row label="Precio neto" value={price.netPrice} />
          <Row label="Precio final" value={price.finalPrice} bold />
          <Row label={`Ganancia ${unit ?? '/ unidad'}`} value={price.profit} emerald />
          <RowPct label="Margen efectivo" value={price.effectiveMarginPct} muted />
        </dl>
      ) : (
        <p className="text-sm text-muted-foreground">Sin canal — el precio es igual al costo.</p>
      )}
    </div>
  );
}

function ContextNotes({ context }: { context: Breakdown['context'] }) {
  const rounded = (context.roundingStep ?? 0) > 0;
  return (
    <div className="mt-3 space-y-1 text-xs text-muted-foreground">
      {context.pricingBase && (
        <p>
          Base:{' '}
          <strong>
            {context.pricingBase === 'INDIVIDUAL'
              ? 'individual (1 unidad)'
              : `tanda ÷ ${context.batchSize ?? 5}`}
          </strong>
          {context.scaleLabel && (
            <>
              {' '}
              · escala <strong>{context.scaleLabel}</strong> (markup{' '}
              {formatNumber(context.scaleMarkupPct ?? 0)}%)
            </>
          )}
        </p>
      )}
      {context.designRaw != null && context.designRaw > 0 && (
        <p>
          Cargo de diseño: crudo {formatMoney(context.designRaw)} → final{' '}
          {formatMoney(context.designSurcharge ?? 0)} (plano, no escala con la cantidad).
        </p>
      )}
      {rounded && (
        <p>
          Precio final redondeado hacia arriba a múltiplo de {formatMoney(context.roundingStep!)}.
          El margen mostrado es exacto (el excedente de redondeo es ganancia extra no
          contabilizada).
        </p>
      )}
    </div>
  );
}

function Row({
  label,
  value,
  sub,
  bold,
  muted,
  emerald,
}: {
  label: string;
  value: number;
  sub?: string;
  bold?: boolean;
  muted?: boolean;
  emerald?: boolean;
}) {
  return (
    <div
      className={`flex items-baseline justify-between gap-2 ${muted ? 'text-muted-foreground' : ''}`}
    >
      <div>
        <div className={bold ? 'font-medium' : ''}>{label}</div>
        {sub && <div className="text-[11px] text-muted-foreground">{sub}</div>}
      </div>
      <div
        className={`font-mono ${bold ? 'font-semibold' : ''} ${
          emerald ? 'text-emerald-700 dark:text-emerald-300' : ''
        }`}
      >
        {formatMoney(value)}
      </div>
    </div>
  );
}

function RowPct({ label, value, muted }: { label: string; value: number; muted?: boolean }) {
  return (
    <div
      className={`flex items-baseline justify-between gap-2 ${muted ? 'text-muted-foreground' : ''}`}
    >
      <div>{label}</div>
      <div className="font-mono">{formatNumber(value)}%</div>
    </div>
  );
}

function Divider() {
  return <div className="my-1 border-t" />;
}

/** Minutos → "Xh Ym" (o "Ym" si es menos de una hora). */
function formatMinutes(minutes: number): string {
  const total = Math.round(minutes);
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m} min`;
  if (m === 0) return `${h} h`;
  return `${h} h ${m} min`;
}
