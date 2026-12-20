import { notFound } from 'next/navigation';
import { api, ApiError } from '@/lib/api-server';
import { requirePermission } from '@/lib/auth';
import { formatDate, formatMoney } from '@/lib/format';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { StatusBadge } from '@/components/status-badge';
import { QuoteActions, type QuoteDto } from './quote-actions';
import { QuoteItemBreakdown } from './quote-item-breakdown';

export default async function QuoteDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission('quote:read');
  // El desglose del cálculo (F25·2), el costo, la ganancia y el markup de cada
  // renglón (F25·7) piden "Ver costos y márgenes". La API además los omite del
  // DTO si no hay permiso.
  const canSeeMargins = user.permissions.includes('pricing:margins:read');
  // Columnas de la tabla: sin el permiso no están "Costo unit." ni "Ganancia unit.".
  const columns = canSeeMargins ? 6 : 4;
  const { id } = await params;

  let quote: QuoteDto;
  try {
    quote = await api<QuoteDto>(`/quotes/${id}`);
  } catch (err) {
    // 403: una cotización sin factura, para quien no tiene "Ver precios sin
    // factura" (F25·3). Para él no existe.
    if (err instanceof ApiError && (err.status === 404 || err.status === 403)) notFound();
    throw err;
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-3xl font-bold font-mono">{quote.code}</h1>
            <StatusBadge status={quote.status} />
          </div>
          <p className="text-muted-foreground">
            {quote.customerName}
            <span
              className={`ml-2 inline-flex items-center rounded-full px-2 py-0.5 text-xs ${
                quote.withInvoice
                  ? 'bg-secondary text-secondary-foreground'
                  : 'bg-amber-500/10 text-amber-700 dark:text-amber-300'
              }`}
              title={quote.channelName ? `Canal: ${quote.channelName}` : undefined}
            >
              {quote.withInvoice ? 'Con factura' : 'Sin factura'}
            </span>
            {quote.fromStore && (
              <span className="ml-2 inline-flex items-center rounded-full bg-secondary px-2 py-0.5 text-xs text-secondary-foreground">
                Pedido de la tienda · se cobra en efectivo al retirar
              </span>
            )}
          </p>
        </div>
        <QuoteActions quote={quote} />
      </header>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Detalle</CardTitle>
            <CardDescription>{quote.itemCount} items.</CardDescription>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-xs uppercase tracking-wider text-muted-foreground">
                  <th className="py-2 pr-4 font-medium">Detalle</th>
                  <th className="py-2 pr-4 font-medium text-right">Cant.</th>
                  {canSeeMargins && (
                    <th className="py-2 pr-4 font-medium text-right">Costo unit.</th>
                  )}
                  <th className="py-2 pr-4 font-medium text-right">Precio unit.</th>
                  {canSeeMargins && (
                    <th className="py-2 pr-4 font-medium text-right">Ganancia unit.</th>
                  )}
                  <th className="py-2 pr-4 font-medium text-right">Subtotal</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {quote.items.flatMap((i) => {
                  const designSurcharge =
                    i.adhocPayload && typeof i.adhocPayload.designSurcharge === 'number'
                      ? i.adhocPayload.designSurcharge
                      : 0;
                  const productLineTotal = i.lineTotal - designSurcharge;
                  // Itemizado de componentes (sin precios): pieces + materials.
                  // Solo se muestra cuando el grupo tiene 2+ componentes.
                  const componentLines: string[] = [];
                  for (const p of i.adhocPayload?.pieces ?? []) {
                    const name = p.name?.trim() || 'Pieza';
                    componentLines.push(p.filamentName ? `${name} (${p.filamentName})` : name);
                  }
                  for (const m of i.adhocPayload?.materials ?? []) {
                    const name = m.materialName?.trim() || 'Insumo';
                    const qty = typeof m.quantity === 'number' ? m.quantity : 1;
                    componentLines.push(`${qty} × ${name}`);
                  }
                  const showComponents = componentLines.length >= 2;
                  const keychainLot = describeKeychainLot(i.adhocPayload);
                  const rows = [
                    <tr key={i.id}>
                      <td className="py-3 pr-4">
                        <div className="font-medium">{i.description}</div>
                        <div className="text-xs text-muted-foreground">
                          {i.productId
                            ? 'Producto del catálogo'
                            : keychainLot
                              ? `Llaveros personalizados — ${keychainLot}`
                              : i.adhocPayload?.templateKind === 'KEYCHAIN'
                                ? `Llavero — tier ${i.adhocPayload.tierLabel ?? ''}` +
                                  (canSeeMargins && i.adhocPayload.appliedMarkupPct != null
                                    ? ` (markup ${i.adhocPayload.appliedMarkupPct}%)`
                                    : '')
                                : 'Pieza a medida'}
                        </div>
                        {i.colors?.map((c) => (
                          <div
                            key={c.pieceName}
                            className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground"
                          >
                            <span
                              aria-hidden
                              className="inline-block h-3 w-3 rounded-full border"
                              style={{ backgroundColor: c.colorHex ?? undefined }}
                            />
                            {c.pieceName}: {c.colorName}
                          </div>
                        ))}
                        {showComponents && (
                          <ul className="mt-1.5 space-y-0.5 text-xs text-muted-foreground">
                            {componentLines.map((line, idx) => (
                              <li key={idx} className="flex items-start gap-1.5">
                                <span className="mt-1 inline-block h-1 w-1 shrink-0 rounded-full bg-muted-foreground/60" />
                                <span>{line}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                        {i.adhocPayload?.templateKind === 'KEYCHAIN' &&
                          !keychainLot &&
                          typeof i.adhocPayload.batchSize === 'number' &&
                          i.adhocPayload.batchSize > 1 && (
                            <div className="mt-1 inline-flex items-center gap-1 rounded border border-primary/30 bg-primary/5 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                              Valores cargados por batch de {i.adhocPayload.batchSize} llaveros
                            </div>
                          )}
                      </td>
                      <td className="py-3 pr-4 text-right font-mono">{i.quantity}</td>
                      {canSeeMargins && (
                        <td className="py-3 pr-4 text-right font-mono text-muted-foreground">
                          {formatMoney(i.unitCost ?? 0)}
                        </td>
                      )}
                      <td className="py-3 pr-4 text-right font-mono">
                        {formatMoney(i.unitPrice)}
                        {keychainLot && (
                          <div
                            className="text-[10px] font-sans text-muted-foreground"
                            title="Las tandas y los sueltos tienen precios distintos: el cliente ve solo el total."
                          >
                            promedio
                          </div>
                        )}
                      </td>
                      {canSeeMargins && (
                        <td
                          className="py-3 pr-4 text-right font-mono text-emerald-700 dark:text-emerald-300"
                          title="Ganancia de bolsillo por unidad — snapshot al crear la cotización."
                        >
                          {formatMoney(i.unitProfit ?? 0)}
                        </td>
                      )}
                      <td className="py-3 pr-4 text-right font-mono font-semibold">
                        {formatMoney(productLineTotal)}
                      </td>
                    </tr>,
                  ];
                  if (designSurcharge > 0) {
                    rows.push(
                      <tr key={`${i.id}-design`} className="text-muted-foreground">
                        <td className="py-2 pr-4 pl-4 text-sm italic">Cargo único de diseño</td>
                        <td colSpan={columns - 2} />
                        <td className="py-2 pr-4 text-right font-mono">
                          {formatMoney(designSurcharge)}
                        </td>
                      </tr>,
                    );
                  }
                  // Desglose de cálculo (con permiso). Snapshot fiel al crear;
                  // B4: fallback para cotizaciones previas a la feature.
                  if (canSeeMargins) {
                    rows.push(
                      <tr key={`${i.id}-bd`}>
                        <td colSpan={columns} className="pb-3 pt-0">
                          {i.pricingBreakdown ? (
                            <QuoteItemBreakdown breakdown={i.pricingBreakdown} />
                          ) : (
                            <p className="rounded-md border border-dashed bg-muted/10 px-3 py-2 text-xs text-muted-foreground">
                              Desglose no disponible — cotización previa a esta función.
                            </p>
                          )}
                        </td>
                      </tr>,
                    );
                  }
                  return rows;
                })}
              </tbody>
              <tfoot className="border-t">
                <tr>
                  <td
                    colSpan={canSeeMargins ? columns - 2 : columns - 1}
                    className="py-2 pr-4 text-right text-sm text-muted-foreground"
                  >
                    Subtotal
                  </td>
                  {canSeeMargins && (
                    <td
                      className="py-2 pr-4 text-right font-mono text-emerald-700 dark:text-emerald-300"
                      title="Ganancia de bolsillo total estimada (Σ unit_profit × cantidad)."
                    >
                      {formatMoney(
                        quote.items.reduce((acc, i) => acc + (i.unitProfit ?? 0) * i.quantity, 0),
                      )}
                    </td>
                  )}
                  <td className="py-2 pr-4 text-right font-mono">{formatMoney(quote.subtotal)}</td>
                </tr>
                {quote.discount > 0 && (
                  <tr>
                    <td
                      colSpan={columns - 1}
                      className="py-2 pr-4 text-right text-sm text-muted-foreground"
                    >
                      Descuento
                    </td>
                    <td className="py-2 pr-4 text-right font-mono">
                      - {formatMoney(quote.discount)}
                    </td>
                  </tr>
                )}
                <tr>
                  <td colSpan={columns - 1} className="py-2 pr-4 text-right font-medium">
                    Total
                  </td>
                  <td className="py-2 pr-4 text-right font-mono text-lg font-bold">
                    {formatMoney(quote.total)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Cliente</CardTitle>
            {quote.customerId && quote.customerProfileSnapshot && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                <a
                  href={`/clientes/${quote.customerId}`}
                  className="inline-flex rounded-md bg-secondary px-2 py-0.5 text-xs font-medium text-secondary-foreground hover:bg-secondary/80"
                >
                  Ver cliente
                </a>
                {quote.customerProfileSnapshot.type && (
                  <span className="inline-flex rounded-md bg-muted px-2 py-0.5 text-xs">
                    {quote.customerProfileSnapshot.type === 'WHOLESALE'
                      ? 'Mayorista'
                      : quote.customerProfileSnapshot.type === 'CONSIGNMENT'
                        ? 'Consignación'
                        : quote.customerProfileSnapshot.type === 'SPECIAL'
                          ? 'Especial'
                          : 'Estándar'}
                  </span>
                )}
                {quote.customerProfileSnapshot.skipChannelCommission && (
                  <span className="inline-flex rounded-md bg-emerald-500/10 px-2 py-0.5 text-xs text-emerald-700 dark:text-emerald-300">
                    Sin comisión
                  </span>
                )}
                {quote.customerProfileSnapshot.skipMarketing && (
                  <span className="inline-flex rounded-md bg-emerald-500/10 px-2 py-0.5 text-xs text-emerald-700 dark:text-emerald-300">
                    Sin marketing
                  </span>
                )}
                {quote.customerProfileSnapshot.skipRegime && (
                  <span className="inline-flex rounded-md bg-emerald-500/10 px-2 py-0.5 text-xs text-emerald-700 dark:text-emerald-300">
                    Sin régimen
                  </span>
                )}
              </div>
            )}
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <Row label="Nombre" value={quote.customerName} />
            {quote.customerEmail && <Row label="Email" value={quote.customerEmail} />}
            {quote.customerPhone && <Row label="Teléfono" value={quote.customerPhone} />}
            {quote.channelName && <Row label="Canal" value={quote.channelName} />}
            <Row label="Factura" value={quote.withInvoice ? 'Sí' : 'No'} />
            {quote.validUntil && <Row label="Válida hasta" value={formatDate(quote.validUntil)} />}
            <Row label="Creada" value={formatDate(quote.createdAt)} />
            {!quote.customerId && (
              <p className="rounded-md border border-muted/40 bg-muted/20 p-2 text-xs text-muted-foreground">
                Cotización walk-in (sin cliente registrado).
              </p>
            )}
            {quote.notes && (
              <div className="border-t pt-2">
                <div className="text-xs text-muted-foreground">Notas</div>
                <p className="mt-1 text-sm">{quote.notes}</p>
              </div>
            )}
            {quote.rejectionNote && (
              <div className="border-t pt-2">
                <div className="text-xs text-muted-foreground">
                  Motivo del rechazo{quote.fromStore && ' · le llegó al cliente'}
                </div>
                <p className="mt-1 whitespace-pre-line text-sm">{quote.rejectionNote}</p>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-2">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right">{value}</span>
    </div>
  );
}

/**
 * "7 tandas de 5 (escala 25-49) + 2 sueltos" de un llavero personalizado por tandas
 * (F24·1). null en los demás ítems y en las cotizaciones de llaveros anteriores.
 */
function describeKeychainLot(payload: QuoteDto['items'][number]['adhocPayload']): string | null {
  if (payload?.templateKind !== 'KEYCHAIN' || typeof payload.batches !== 'number') return null;
  const parts: string[] = [];
  if (payload.batches > 0) {
    const scale = payload.tierLabel ? ` (escala ${payload.tierLabel})` : '';
    parts.push(
      `${payload.batches} ${payload.batches === 1 ? 'tanda' : 'tandas'} de ${payload.batchSize ?? ''}${scale}`,
    );
  }
  const loose = payload.loose ?? 0;
  if (loose > 0) parts.push(`${loose} ${loose === 1 ? 'suelto' : 'sueltos'}`);
  return parts.join(' + ');
}
