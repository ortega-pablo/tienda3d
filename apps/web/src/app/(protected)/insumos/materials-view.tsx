'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  Boxes,
  ChevronDown,
  ChevronRight,
  Download,
  History,
  Palette,
  Plus,
} from 'lucide-react';
import type { RemovalOutcome, RemovalResultDto } from '@tienda3d/shared';
import { countLabel, LIST_NOUNS } from '@tienda3d/shared';
import { toast } from 'sonner';
import { api } from '@/lib/api-client';
import { handleApiError } from '@/lib/handle-error';
import { useConfirm } from '@/components/confirm-provider';
import { formatMoney, formatNumber } from '@/lib/format';
import { ReactivateButton } from '@/components/reactivate-button';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useHasPermission } from '@/components/user-provider';
import { MaterialDialog } from './material-dialog';
import { MovementsDialog } from './movements-dialog';
import { PricesDialog } from './prices-dialog';

export type MaterialType = 'FILAMENT' | 'SHEET' | 'PACKAGING' | 'HARDWARE' | 'OTHER';
export type MaterialUnit = 'KG' | 'G' | 'UNIT' | 'REAM' | 'METER' | 'LITER';

export interface MaterialDto {
  id: string;
  name: string;
  sku: string | null;
  type: MaterialType;
  unit: MaterialUnit;
  parentId: string | null;
  brand: string | null;
  color: string | null;
  colorHex: string | null;
  densityGCm3: number | null;
  wastePct: number;
  /**
   * Logic C v3 — % aplicado al costo bruto del insumo para reposición de stock.
   * Llega solo con "Ver costos y márgenes" (F25·8), igual que `currentPrice`.
   */
  replenishmentMarkupPct?: number;
  currentStock: number;
  minStock: number;
  lowStockAlert: boolean;
  notes: string | null;
  imageUrl: string | null;
  isActive: boolean;
  currentPrice?: {
    id: string;
    price: number;
    packSize: number | null;
    packPrice: number | null;
    currency: string;
    supplierName: string;
  } | null;
  children?: MaterialDto[];
}

export interface SupplierLite {
  id: string;
  name: string;
  isActive: boolean;
}

const TYPE_LABEL: Record<MaterialType, string> = {
  FILAMENT: 'Filamentos',
  SHEET: 'Hojas',
  PACKAGING: 'Packaging',
  HARDWARE: 'Hardware',
  OTHER: 'Otros',
};

const TABS: Array<{ key: MaterialType | 'ALL'; label: string }> = [
  { key: 'ALL', label: 'Todos' },
  { key: 'FILAMENT', label: 'Filamentos' },
  { key: 'SHEET', label: 'Hojas' },
  { key: 'PACKAGING', label: 'Packaging' },
  { key: 'HARDWARE', label: 'Hardware' },
  { key: 'OTHER', label: 'Otros' },
];

interface DialogContext {
  mode: 'create' | 'edit';
  material: MaterialDto | null;
  parent?: MaterialDto;
}

export function MaterialsView({
  initialMaterials,
  suppliers,
}: {
  initialMaterials: MaterialDto[];
  suppliers: SupplierLite[];
}) {
  const can = useHasPermission();
  const canWrite = can('material:write');
  // El precio vigente, el historial de precios y el reabastecimiento piden
  // "Ver costos y márgenes" (F25·8): sin él, la API no los manda.
  const canSeeCost = can('pricing:margins:read');
  const router = useRouter();
  const confirm = useConfirm();
  const [materials, setMaterials] = useState(initialMaterials);
  const [activeTab, setActiveTab] = useState<MaterialType | 'ALL'>('ALL');
  const [dialog, setDialog] = useState<DialogContext | null>(null);
  const [showingPricesFor, setShowingPricesFor] = useState<MaterialDto | null>(null);
  const [showingStockFor, setShowingStockFor] = useState<MaterialDto | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());

  const filtered = useMemo(
    () => materials.filter((m) => (activeTab === 'ALL' ? true : m.type === activeTab)),
    [materials, activeTab],
  );

  // Low stock counts only consider stockable rows: non-filament leaves and
  // filament children (variants). Filament parents don't carry stock.
  const lowStockCount = useMemo(() => {
    let count = 0;
    for (const m of materials) {
      if (m.type === 'FILAMENT') {
        for (const child of m.children ?? []) {
          if (child.lowStockAlert && child.currentStock < child.minStock) count++;
        }
      } else if (m.lowStockAlert && m.currentStock < m.minStock) {
        count++;
      }
    }
    return count;
  }, [materials]);

  const upsertMaterial = (m: MaterialDto, isNew: boolean) => {
    setMaterials((list) => {
      if (m.parentId) {
        // Variant: insert into parent's children array.
        return list.map((p) =>
          p.id === m.parentId
            ? {
                ...p,
                children: isNew
                  ? [...(p.children ?? []), m]
                  : (p.children ?? []).map((c) => (c.id === m.id ? m : c)),
              }
            : p,
        );
      }
      // Top-level row
      return isNew ? [...list, m] : list.map((x) => (x.id === m.id ? m : x));
    });
    if (m.parentId) setExpanded((s) => new Set(s).add(m.parentId!));
    setDialog(null);
    router.refresh();
  };

  /** Pone en la lista la fila que devolvió la API: un insumo, o un color dentro de su filamento. */
  const replaceMaterial = (m: MaterialDto) => {
    setMaterials((list) => {
      if (m.parentId) {
        return list.map((p) =>
          p.id === m.parentId
            ? { ...p, children: (p.children ?? []).map((c) => (c.id === m.id ? m : c)) }
            : p,
        );
      }
      return list.map((x) => (x.id === m.id ? m : x));
    });
  };

  /** Saca de la lista un insumo que se borró, o un color de su filamento. */
  const dropMaterial = (m: MaterialDto) => {
    setMaterials((list) =>
      m.parentId
        ? list.map((p) =>
            p.id === m.parentId
              ? { ...p, children: (p.children ?? []).filter((c) => c.id !== m.id) }
              : p,
          )
        : list.filter((x) => x.id !== m.id),
    );
  };

  /**
   * Vuelve a activo un insumo o un color (F26·5). Un filamento vuelve con sus
   * colores, y un color, con su filamento si estaba inactivo: se vuelve a leer
   * la fila del filamento entera.
   */
  const reactivate = async (m: MaterialDto, parent?: MaterialDto) => {
    try {
      const updated = await api<MaterialDto>(`/materials/${m.id}`, {
        method: 'PATCH',
        body: { isActive: true },
      });
      replaceMaterial(parent ? await api<MaterialDto>(`/materials/${parent.id}`) : updated);
      toast.success(reactivatedMessage(m, parent));
      router.refresh();
    } catch (err) {
      handleApiError(err);
    }
  };

  /**
   * "✕": sin historia se borra y sale de la lista; con historia la API lo
   * desactiva (un filamento, con sus colores) y se vuelve a leer la fila, que
   * queda inactiva con "Reactivar" (F27·4).
   */
  const remove = async (m: MaterialDto) => {
    const ok = await confirm({
      title: `¿Eliminar ${m.parentId ? 'variante' : 'insumo'} "${m.name}"?`,
      description: removalWarning(m),
      confirmLabel: 'Eliminar',
      variant: 'destructive',
    });
    if (!ok) return;
    try {
      const { outcome } = await api<RemovalResultDto>(`/materials/${m.id}`, { method: 'DELETE' });
      if (outcome === 'deleted') dropMaterial(m);
      else replaceMaterial(await api<MaterialDto>(`/materials/${m.id}`));
      toast.success(removedMessage(m, outcome));
      router.refresh();
    } catch (err) {
      handleApiError(err);
    }
  };

  const toggleExpand = (id: string) => {
    setExpanded((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1 rounded-md border bg-card p-1">
          {TABS.map((t) => (
            <button
              key={t.key}
              onClick={() => setActiveTab(t.key)}
              className={
                activeTab === t.key
                  ? 'rounded px-3 py-1.5 text-sm font-medium bg-secondary text-secondary-foreground'
                  : 'rounded px-3 py-1.5 text-sm text-muted-foreground hover:bg-accent'
              }
            >
              {t.label}
            </button>
          ))}
        </div>
        <div className="flex gap-2">
          <Button asChild variant="outline">
            <a href="/api/reports/stock-snapshot.csv" download>
              <Download className="h-4 w-4" />
              CSV
            </a>
          </Button>
          {canWrite && (
            <Button onClick={() => setDialog({ mode: 'create', material: null })}>
              <Plus className="h-4 w-4" />
              Nuevo insumo
            </Button>
          )}
        </div>
      </div>

      {lowStockCount > 0 && (
        <div className="flex items-center gap-2 rounded-md border border-warning/30 bg-warning/10 p-3 text-sm">
          <AlertTriangle className="h-4 w-4 text-warning" />
          <span>
            <strong>{lowStockCount}</strong> insumo(s) bajo stock mínimo.
          </span>
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle>{countLabel(filtered.length, LIST_NOUNS.materials)}</CardTitle>
          <CardDescription>
            {activeTab === 'ALL' ? 'Todos los tipos' : TYPE_LABEL[activeTab]}
            {activeTab === 'FILAMENT' || activeTab === 'ALL'
              ? ' · Los filamentos se agrupan por marca; cada color es una variante con su propio stock.'
              : ''}
          </CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-xs uppercase tracking-wider text-muted-foreground">
                <th className="py-2 pr-4 font-medium">Insumo</th>
                <th className="py-2 pr-4 font-medium">Stock</th>
                <th className="py-2 pr-4 font-medium">
                  {canSeeCost ? 'Desperdicio · Reab.' : 'Desperdicio'}
                </th>
                {canSeeCost && (
                  <>
                    <th className="py-2 pr-4 font-medium">Precio vigente</th>
                    <th className="py-2 pr-4 font-medium">Proveedor</th>
                  </>
                )}
                <th className="py-2 font-medium" />
              </tr>
            </thead>
            <tbody className="divide-y">
              {filtered.map((m) => {
                const isFilamentParent = m.type === 'FILAMENT';
                const children = m.children ?? [];
                const isExpanded = expanded.has(m.id);
                const hasChildren = children.length > 0;
                const lowStock =
                  !isFilamentParent && m.lowStockAlert && m.currentStock < m.minStock;

                return (
                  <FragmentSafe key={m.id}>
                    <tr
                      className={`${isFilamentParent ? 'bg-muted/10' : ''} ${
                        m.isActive ? '' : 'opacity-60'
                      }`}
                    >
                      <td className="py-3 pr-4">
                        <div className="flex items-center gap-2">
                          {isFilamentParent ? (
                            <button
                              onClick={() => toggleExpand(m.id)}
                              className="text-muted-foreground hover:text-foreground"
                              title={isExpanded ? 'Colapsar' : 'Expandir variantes'}
                              aria-label={`${isExpanded ? 'Colapsar' : 'Expandir'} las variantes de ${m.name}`}
                            >
                              {isExpanded ? (
                                <ChevronDown className="h-4 w-4" />
                              ) : (
                                <ChevronRight className="h-4 w-4" />
                              )}
                            </button>
                          ) : (
                            <span className="inline-block w-4" />
                          )}
                          <div>
                            <div className="flex items-center gap-2 font-medium">
                              {m.name}
                              {!m.isActive && (
                                <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-muted-foreground">
                                  inactivo
                                </span>
                              )}
                            </div>
                            <div className="text-xs text-muted-foreground">
                              {m.brand && `${m.brand}`}
                              {isFilamentParent && hasChildren
                                ? ` · ${children.length} variante${children.length === 1 ? '' : 's'}`
                                : ''}
                              {isFilamentParent && !hasChildren ? ' · sin variantes' : ''}
                              {m.sku && ` · ${m.sku}`}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="py-3 pr-4">
                        {isFilamentParent ? (
                          <span className="text-xs text-muted-foreground">por variante</span>
                        ) : (
                          <>
                            <div className={lowStock ? 'text-destructive' : ''}>
                              <span className="font-mono">{formatNumber(m.currentStock, 3)}</span>{' '}
                              <span className="text-xs text-muted-foreground">
                                {m.unit.toLowerCase()}
                              </span>
                            </div>
                            {m.minStock > 0 && (
                              <div className="text-xs text-muted-foreground">
                                mín {formatNumber(m.minStock, 3)}
                              </div>
                            )}
                          </>
                        )}
                      </td>
                      <td className="py-3 pr-4 font-mono">
                        {formatNumber(m.wastePct)}%
                        {canSeeCost && (
                          <>
                            {' '}
                            <span className="text-[10px] text-muted-foreground">·</span>{' '}
                            <span className="text-muted-foreground">
                              {formatNumber(m.replenishmentMarkupPct ?? 0)}%
                            </span>
                          </>
                        )}
                      </td>
                      {canSeeCost && (
                        <td className="py-3 pr-4 font-mono">
                          {m.currentPrice ? (
                            <>
                              {formatMoney(m.currentPrice.price, m.currentPrice.currency)}
                              {m.currentPrice.packSize != null &&
                                m.currentPrice.packPrice != null && (
                                  <div className="text-[10px] font-normal text-muted-foreground">
                                    {formatMoney(m.currentPrice.packPrice, m.currentPrice.currency)}{' '}
                                    / {m.currentPrice.packSize} {m.unit.toLowerCase()}
                                  </div>
                                )}
                            </>
                          ) : (
                            '—'
                          )}
                        </td>
                      )}
                      {canSeeCost && (
                        <td className="py-3 pr-4 text-muted-foreground">
                          {m.currentPrice?.supplierName ?? '—'}
                        </td>
                      )}
                      <td className="py-3 text-right">
                        <div className="flex justify-end gap-1">
                          {!isFilamentParent && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setShowingStockFor(m)}
                              aria-label={`Stock de ${m.name}`}
                            >
                              <Boxes className="h-4 w-4" />
                              <span className="hidden sm:inline">Stock</span>
                            </Button>
                          )}
                          {canSeeCost && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setShowingPricesFor(m)}
                              aria-label={`Precios de ${m.name}`}
                            >
                              <History className="h-4 w-4" />
                              <span className="hidden sm:inline">Precios</span>
                            </Button>
                          )}
                          {canWrite && isFilamentParent && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() =>
                                setDialog({ mode: 'create', material: null, parent: m })
                              }
                              title="Agregar color"
                              aria-label={`Agregar color a ${m.name}`}
                            >
                              <Palette className="h-4 w-4" />
                              <span className="hidden sm:inline">Color</span>
                            </Button>
                          )}
                          {canWrite && (
                            <>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => setDialog({ mode: 'edit', material: m })}
                              >
                                Editar
                              </Button>
                              {m.isActive ? (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => remove(m)}
                                  aria-label={`Eliminar ${m.name}`}
                                >
                                  ✕
                                </Button>
                              ) : (
                                <ReactivateButton
                                  onReactivate={() => reactivate(m)}
                                  title={
                                    children.some((c) => !c.isActive)
                                      ? 'Vuelve con sus variantes'
                                      : undefined
                                  }
                                />
                              )}
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                    {isFilamentParent &&
                      isExpanded &&
                      children.map((c) => {
                        const childLow = c.lowStockAlert && c.currentStock < c.minStock;
                        return (
                          <tr key={c.id} className={`bg-card ${c.isActive ? '' : 'opacity-60'}`}>
                            <td className="py-2 pr-4 pl-8">
                              <div className="flex items-center gap-2">
                                {c.colorHex && (
                                  <span
                                    className="h-4 w-4 shrink-0 rounded-full border"
                                    style={{ backgroundColor: c.colorHex }}
                                  />
                                )}
                                <div>
                                  <div className="flex items-center gap-2 font-medium">
                                    {c.color ?? c.name}
                                    {!c.isActive && (
                                      <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-muted-foreground">
                                        inactivo
                                      </span>
                                    )}
                                  </div>
                                  {c.sku && (
                                    <div className="text-xs text-muted-foreground">{c.sku}</div>
                                  )}
                                </div>
                              </div>
                            </td>
                            <td className="py-2 pr-4">
                              <div className={childLow ? 'text-destructive' : ''}>
                                <span className="font-mono">{formatNumber(c.currentStock, 3)}</span>{' '}
                                <span className="text-xs text-muted-foreground">
                                  {c.unit.toLowerCase()}
                                </span>
                              </div>
                              {c.minStock > 0 && (
                                <div className="text-xs text-muted-foreground">
                                  mín {formatNumber(c.minStock, 3)}
                                </div>
                              )}
                            </td>
                            <td className="py-2 pr-4 font-mono text-muted-foreground">hereda</td>
                            {canSeeCost && (
                              <>
                                <td className="py-2 pr-4 font-mono text-muted-foreground">
                                  hereda
                                </td>
                                <td className="py-2 pr-4 text-muted-foreground">—</td>
                              </>
                            )}
                            <td className="py-2 text-right">
                              <div className="flex justify-end gap-1">
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => setShowingStockFor(c)}
                                  aria-label={`Stock de ${c.name}`}
                                >
                                  <Boxes className="h-4 w-4" />
                                  <span className="hidden sm:inline">Stock</span>
                                </Button>
                                {canWrite && (
                                  <>
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      onClick={() =>
                                        setDialog({ mode: 'edit', material: c, parent: m })
                                      }
                                    >
                                      Editar
                                    </Button>
                                    {c.isActive ? (
                                      <Button
                                        variant="ghost"
                                        size="sm"
                                        onClick={() => remove(c)}
                                        aria-label={`Eliminar ${c.name}`}
                                      >
                                        ✕
                                      </Button>
                                    ) : (
                                      <ReactivateButton
                                        onReactivate={() => reactivate(c, m)}
                                        title={
                                          m.isActive ? undefined : `Vuelve junto con "${m.name}"`
                                        }
                                      />
                                    )}
                                  </>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                  </FragmentSafe>
                );
              })}
              {filtered.length === 0 && (
                <tr>
                  <td
                    colSpan={canSeeCost ? 6 : 4}
                    className="py-8 text-center text-sm text-muted-foreground"
                  >
                    Sin insumos cargados.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </CardContent>
      </Card>

      {dialog && (
        <MaterialDialog
          material={dialog.material}
          parent={dialog.parent ?? null}
          onClose={() => setDialog(null)}
          onSaved={upsertMaterial}
          // "Stock" se abre encima del formulario, que no pierde lo que se cargó (F27·3).
          onAdjustStock={dialog.material ? () => setShowingStockFor(dialog.material) : undefined}
        />
      )}
      {showingPricesFor && (
        <PricesDialog
          material={showingPricesFor}
          suppliers={suppliers}
          onClose={() => setShowingPricesFor(null)}
          onMaterialUpdated={(m) => {
            replaceMaterial(m);
            setShowingPricesFor(m);
          }}
        />
      )}
      {showingStockFor && (
        <MovementsDialog
          material={showingStockFor}
          onClose={() => setShowingStockFor(null)}
          onMaterialUpdated={(m) => {
            replaceMaterial(m);
            setShowingStockFor(m);
            // Si se abrió desde "Editar", el formulario muestra el stock nuevo.
            setDialog((d) => (d?.material?.id === m.id ? { ...d, material: m } : d));
          }}
        />
      )}
    </div>
  );
}

/**
 * Qué historia hace que "✕" lo desactive en lugar de borrarlo (`MaterialsService.remove`):
 * un color, o un filamento por sus colores, también la tiene si quedó en variantes viejas
 * de la tienda (F27·20).
 */
function removalWarning(m: MaterialDto): string {
  if (m.parentId) {
    return 'Si tiene movimientos de stock o quedó en variantes viejas de la tienda, se desactiva en lugar de eliminarse.';
  }
  if (m.type === 'FILAMENT') {
    return (m.children ?? []).length > 0
      ? 'Si alguna de sus variantes tiene movimientos de stock o quedó en variantes viejas de la tienda, se desactiva junto con sus variantes en lugar de eliminarse.'
      : 'Si tiene movimientos de stock, se desactiva en lugar de eliminarse.';
  }
  return 'Si tiene movimientos de stock o está en un producto, se desactiva en lugar de eliminarse.';
}

/** Lo que pasó al borrarlo, según la API: eliminado, o desactivado por su historia. */
function removedMessage(m: MaterialDto, outcome: RemovalOutcome): string {
  if (m.parentId) {
    return outcome === 'deleted'
      ? 'Variante eliminada.'
      : 'Variante desactivada: tiene movimientos de stock o quedó en variantes viejas de la tienda.';
  }
  if (outcome === 'deleted') return 'Insumo eliminado.';
  if (m.type !== 'FILAMENT') {
    return 'Insumo desactivado: tiene movimientos de stock o está en un producto.';
  }
  const variants = (m.children ?? []).filter((c) => c.isActive).length;
  const withVariants =
    variants === 0 ? '' : `, con ${variants === 1 ? 'su variante' : `sus ${variants} variantes`}`;
  return `Insumo desactivado${withVariants}: tiene movimientos de stock o quedó en variantes viejas de la tienda.`;
}

/** Qué volvió además del insumo: sus variantes, o el filamento de la variante. */
function reactivatedMessage(m: MaterialDto, parent?: MaterialDto): string {
  if (parent) {
    return parent.isActive
      ? 'Variante reactivada.'
      : `Variante reactivada, junto con "${parent.name}".`;
  }
  const variants = (m.children ?? []).filter((c) => !c.isActive).length;
  if (variants === 0) return 'Insumo reactivado.';
  return `Insumo reactivado, con ${variants === 1 ? 'su variante' : `sus ${variants} variantes`}.`;
}

function FragmentSafe({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
