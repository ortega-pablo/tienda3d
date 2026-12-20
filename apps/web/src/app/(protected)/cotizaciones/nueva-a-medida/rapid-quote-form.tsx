'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Plus, Save, Trash2, Zap } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api-client';
import type { QuoteItemInputDto } from '@tienda3d/shared';
import { PricingWarnings } from '@/components/pricing-warnings';
import { useHasPermission } from '@/components/user-provider';
import { handleApiError } from '@/lib/handle-error';
import { formatMoney } from '@/lib/format';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';

export interface FilamentLite {
  id: string;
  name: string;
}
export interface CustomerOption {
  id: string;
  name: string;
  type: 'STANDARD' | 'WHOLESALE' | 'CONSIGNMENT' | 'SPECIAL';
  email: string | null;
  phone: string | null;
  isActive: boolean;
  skipChannelCommission: boolean;
  skipMarketing: boolean;
  skipRegime: boolean;
  skipReinvestment: boolean;
}

export interface MaterialLite {
  id: string;
  name: string;
  type: 'FILAMENT' | 'SHEET' | 'PACKAGING' | 'HARDWARE' | 'OTHER';
  unit: string;
  isActive: boolean;
}

export interface PieceDraft {
  name: string;
  grams: string;
  printMinutes: string;
  filamentId: string;
  /**
   * Id del grupo al que pertenece la pieza. En modo ADHOC libre, el
   * vendedor puede crear varios grupos y asignar piezas a uno u otro
   * para que cada grupo cotice como un item separado. Si la pieza queda
   * con un `groupId` que ya no existe (porque el vendedor borró el
   * grupo), el builder la trata como huérfana y la mete en un grupo
   * adicional automático al guardar.
   */
  groupId: string;
  /**
   * Solo en modo keychain: 'BATCH' = pieza de la tanda (placa), base de las
   * escalas 5+; 'INDIVIDUAL' = pieza para 1 unidad, base de la escala 1-4.
   * En modo ADHOC libre se ignora (todas van a `pieces`).
   */
  scope: 'INDIVIDUAL' | 'BATCH';
}
export interface MaterialDraft {
  materialId: string;
  quantity: string;
  groupId: string;
}

/**
 * Cada grupo termina siendo un ADHOC item en la cotización. El motor
 * calcula y costea cada grupo por separado. El grupo NO se persiste como
 * entidad — solo se usa para particionar el payload en N items al
 * guardar.
 *
 * `designMinutes` queda fuera de los grupos: es cargo único del proyecto
 * entero (un solo modelo 3D, se cobra una sola vez). El builder lo
 * asigna al primer grupo no vacío.
 */
export interface GroupDraft {
  id: string;
  name: string;
  quantity: string;
  assemblyMinutes: string;
  managementMinutes: string;
}

/**
 * Estado inicial para precargar el form al "usar una cotización como base"
 * (re-cotizar). Lo arma el server-side desde el `QuoteDto` (ver
 * `quote-prefill.ts`). Ausente = form vacío / defaults de siempre.
 */
/** La solicitud de personalización que se está cotizando (F15·3). */
export interface QuoteFromRequest {
  id: string;
  customerId: string;
  name: string;
  email: string;
  phone: string | null;
  idea: string;
}

export interface RapidQuoteInitialState {
  customerId: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  customerNotes: string;
  withoutInvoice: boolean;
  discount: string;
  notes: string;
  description: string;
  designMinutes: string;
  groups: GroupDraft[];
  pieces: PieceDraft[];
  materials: MaterialDraft[];
}

/** Id estable del grupo default — siempre existe al arrancar el form. */
const DEFAULT_GROUP_ID = 'g1';

/** Fila de pieza sin gramos ni minutos: no es una pieza impresa (F27·1). */
const isBlankPiece = (p: PieceDraft) =>
  Number(p.grams || '0') <= 0 && Number(p.printMinutes || '0') <= 0;

/** Grupo con minutos de armado o de gestión: un trabajo de pura mano de obra se cotiza (F27·12). */
const hasLaborMinutes = (g: GroupDraft) =>
  Number(g.assemblyMinutes || '0') > 0 || Number(g.managementMinutes || '0') > 0;

interface Preview {
  /** El costo y la ganancia llegan solo con "Ver costos y márgenes" (F25·7). */
  unitCost?: number;
  unitPrice: number;
  unitProfit?: number;
  lineTotal: number;
  designSurcharge: number;
  /** Avisos del motor: filamento sin precio, comisión faltante, etc. */
  warnings?: string[];
  /** Llavero personalizado (F24·1): tandas al precio de tanda y sueltos al individual. */
  keychain?: {
    batchSize: number;
    batches: number;
    loose: number;
    scaleLabel: string;
    batchPrice: number | null;
    individualPrice: number;
  };
}

/** Suma dos valores que pueden no llegar (sin "Ver costos y márgenes", F25·7). */
const addKnown = (a: number | undefined, b: number | undefined) =>
  a == null || b == null ? undefined : a + b;

/**
 * Una fila del preview multi-grupo. Hay una por cada item ADHOC que
 * `buildItems()` produjo. La descripción coincide con `item.description`
 * (que es el `name` del grupo, o "Grupo Adicional" para huérfanos).
 */
interface GroupPreviewRow {
  description: string;
  quantity: number;
  preview: Preview;
}

export interface KeychainTierLite {
  id: string;
  minQty: number;
  maxQty: number | null;
  markupPct: number;
}

export interface KeychainDefaultsLite {
  pieceName: string;
  pieceGrams: number;
  piecePrintMinutes: number;
  pieceFilamentId: string | null;
  assemblyMinutes: number;
  managementMinutes: number;
  materials: Array<{ materialId: string; quantity: number; sortOrder: number }>;
}

/** Tabla "Precios por escala" (F24·1): un llavero suelto y una tanda por escala. */
interface KeychainMatrix {
  batchSize: number;
  individualPrice: number;
  tiers: Array<{
    tierId: string;
    tierLabel: string;
    minQty: number;
    maxQty: number | null;
    /** Solo con "Ver costos y márgenes" (F25·7). */
    markupPct?: number;
    batchPrice: number | null;
  }>;
}

/**
 * Form compartido entre "cotización a medida" libre y "cotización de
 * llaveros en cantidad". El modo se controla con `mode`:
 *
 *   - 'adhoc'    : cantidad libre (input numérico), sin tier override.
 *   - 'keychain' : cantidad en grilla fija (1..4 o múltiplo de 5),
 *                  con badge de tier aplicada y `templateKind: 'KEYCHAIN'`
 *                  en el payload para que el backend valide + aplique el
 *                  markup de la tier seedeada en `keychain_tiers`.
 *
 * El canal no es seleccionable: por default cotiza contra Venta Directa
 * (`ventaDirectaId`), y cuando el usuario tilda "Operación sin factura"
 * el canal pasa a Efectivo (`efectivoId`). Los ids se hidratan del
 * server-side al cargar la página. Sin "Ver precios sin factura" (F25·3),
 * `efectivoId` es null y la casilla no aparece.
 */
export function RapidQuoteForm({
  filaments,
  nonFilaments,
  customers,
  ventaDirectaId,
  efectivoId,
  mode = 'adhoc',
  keychainTiers = [],
  batchSize = 1,
  keychainDefaults,
  initialState,
  prefillNotice,
  fromRequest,
}: {
  filaments: FilamentLite[];
  nonFilaments: MaterialLite[];
  customers: CustomerOption[];
  ventaDirectaId: string;
  efectivoId: string | null;
  mode?: 'adhoc' | 'keychain';
  keychainTiers?: KeychainTierLite[];
  /** Precarga al re-cotizar desde una cotización existente (ver quote-prefill.ts). */
  initialState?: RapidQuoteInitialState;
  /** Avisos de precarga (p.ej. insumo del payload que ya no está activo). */
  prefillNotice?: string[];
  /**
   * Tamaño del batch para modo keychain. Si > 1, los labels/help-text
   * indican que los inputs se cargan como totales para `batchSize`
   * llaveros (el backend divide al costear). Default 1 = comportamiento
   * legacy (per-unidad).
   */
  batchSize?: number;
  /**
   * Valores default que el vendedor ve precargados al abrir el form en
   * modo keychain (pieza, insumos, tiempos). Editable en
   * `/parametros/llaveros`. Si está ausente o el modo es 'adhoc', el
   * form arranca con el placeholder genérico ("Pieza" vacía).
   */
  keychainDefaults?: KeychainDefaultsLite;
  /**
   * Cotizar una solicitud de personalización de la tienda (F15·3): precarga el
   * cliente y su idea, y al guardar la cotización queda vinculada.
   */
  fromRequest?: QuoteFromRequest;
}) {
  const router = useRouter();
  // El costo, la ganancia y el markup piden "Ver costos y márgenes" (F25·7).
  const canSeeMargins = useHasPermission()('pricing:margins:read');
  const [customerId, setCustomerId] = useState(
    initialState?.customerId ?? fromRequest?.customerId ?? '',
  );
  const [customer, setCustomer] = useState(
    initialState
      ? {
          name: initialState.customerName,
          email: initialState.customerEmail,
          phone: initialState.customerPhone,
          notes: initialState.customerNotes,
        }
      : fromRequest
        ? {
            name: fromRequest.name,
            email: fromRequest.email,
            phone: fromRequest.phone ?? '',
            notes: fromRequest.idea,
          }
        : { name: '', email: '', phone: '', notes: '' },
  );
  // Sin tildar = con factura = Venta Directa. Tildado = sin factura = Efectivo.
  const [withoutInvoice, setWithoutInvoice] = useState(
    efectivoId !== null && (initialState?.withoutInvoice ?? false),
  );
  const channelId = withoutInvoice && efectivoId ? efectivoId : ventaDirectaId;

  const selectedCustomer = customers.find((c) => c.id === customerId) ?? null;

  const onCustomerChange = (id: string) => {
    setCustomerId(id);
    setPreview(null);
    setGroupPreviews(null);
    const c = customers.find((x) => x.id === id);
    if (c) {
      setCustomer({ name: c.name, email: c.email ?? '', phone: c.phone ?? '', notes: '' });
    } else {
      setCustomer({ name: '', email: '', phone: '', notes: '' });
    }
  };
  const [discount, setDiscount] = useState(initialState?.discount ?? '0');
  const [notes, setNotes] = useState(initialState?.notes ?? '');

  const isKeychain = mode === 'keychain';
  // Solo a medida: el llavero necesita sus piezas (F24·1).
  const hasLabor = (g: GroupDraft) => !isKeychain && hasLaborMinutes(g);
  // En modo keychain los insumos y adicionales se cargan POR UNIDAD (solo las
  // piezas de la tanda se dividen por batchSize al costear). El sufijo aclara
  // la semántica en los labels.
  const perUnitSuffix = isKeychain ? ' (por unidad)' : '';
  const [description, setDescription] = useState(
    initialState?.description ?? (isKeychain ? 'Llavero personalizado' : 'Pieza a medida'),
  );
  // `quantity`, `assemblyMinutes`, `managementMinutes` viven en `groups[0]`
  // (definido más abajo). Los alias para retro-compatibilidad del render
  // se exponen después de declarar `groups`.
  // Pre-carga en modo keychain: tomamos los defaults configurados en
  // `/parametros/llaveros` (pieza, insumos, tiempos). En modo ADHOC libre
  // arrancamos con el placeholder vacío de siempre. El vendedor puede
  // editar/quitar/agregar lo que quiera.
  const initialPieces: PieceDraft[] = useMemo(() => {
    if (initialState) return initialState.pieces;
    if (isKeychain && keychainDefaults) {
      // El default representa la placa (tanda de N), así que lo precargamos en
      // la sección BATCH. La sección individual arranca vacía.
      return [
        {
          name: keychainDefaults.pieceName || 'Llavero',
          grams: keychainDefaults.pieceGrams > 0 ? String(keychainDefaults.pieceGrams) : '',
          printMinutes:
            keychainDefaults.piecePrintMinutes > 0
              ? String(keychainDefaults.piecePrintMinutes)
              : '',
          filamentId: keychainDefaults.pieceFilamentId ?? filaments[0]?.id ?? '',
          groupId: DEFAULT_GROUP_ID,
          scope: 'BATCH',
        },
      ];
    }
    return [
      {
        name: 'Pieza',
        grams: '',
        printMinutes: '',
        filamentId: filaments[0]?.id ?? '',
        groupId: DEFAULT_GROUP_ID,
        scope: isKeychain ? 'BATCH' : 'INDIVIDUAL',
      },
    ];
    // Solo corre una vez al montar — el form es controlado a partir de ahí.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const initialMaterials: MaterialDraft[] = useMemo(() => {
    if (initialState) return initialState.materials;
    if (isKeychain && keychainDefaults) {
      return keychainDefaults.materials.map((m) => ({
        materialId: m.materialId,
        quantity: String(m.quantity),
        groupId: DEFAULT_GROUP_ID,
      }));
    }
    return [];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [pieces, setPieces] = useState<PieceDraft[]>(initialPieces);
  const [materials, setMaterials] = useState<MaterialDraft[]>(initialMaterials);

  /**
   * Grupos del form. El grupo default `g1` siempre existe — backs los
   * campos cantidad / armado / gestión cuando no hay multi-grupo. En
   * modo keychain queda fijo en 1 (la grilla de tiers no soporta grupos).
   */
  const [groups, setGroups] = useState<GroupDraft[]>(
    initialState?.groups ?? [
      {
        id: DEFAULT_GROUP_ID,
        name: isKeychain ? 'Llavero' : 'Grupo 1',
        quantity: '1',
        assemblyMinutes:
          isKeychain && keychainDefaults ? String(keychainDefaults.assemblyMinutes) : '0',
        managementMinutes:
          isKeychain && keychainDefaults ? String(keychainDefaults.managementMinutes) : '0',
      },
    ],
  );
  const [designMinutes, setDesignMinutes] = useState(initialState?.designMinutes ?? '0');

  // Atajos al primer grupo: en single-group (default) este es EL grupo,
  // y la UI usa estos getters/setters directos en lugar de los del array.
  const firstGroup = groups[0]!;
  const setFirstGroup = (patch: Partial<GroupDraft>) => {
    setGroups((arr) => arr.map((g, i) => (i === 0 ? { ...g, ...patch } : g)));
  };
  // Alias legibles para minimizar el diff en el render existente.
  const quantity = firstGroup.quantity;
  const setQuantity = (v: string) => setFirstGroup({ quantity: v });
  const assemblyMinutes = firstGroup.assemblyMinutes;
  const setAssemblyMinutes = (v: string) => setFirstGroup({ assemblyMinutes: v });
  const managementMinutes = firstGroup.managementMinutes;
  const setManagementMinutes = (v: string) => setFirstGroup({ managementMinutes: v });

  // ----- Helpers de multi-grupo (solo modo ADHOC; keychain queda en 1) -----
  const hasMultipleGroups = !isKeychain && groups.length > 1;
  const addGroup = () => {
    if (isKeychain) return;
    setGroups((arr) => {
      const nextNumber = arr.length + 1;
      const newId = `g${nextNumber}_${Date.now()}`;
      return [
        ...arr,
        {
          id: newId,
          name: `Grupo ${nextNumber}`,
          quantity: '1',
          assemblyMinutes: '0',
          managementMinutes: '0',
        },
      ];
    });
  };
  const updateGroup = (id: string, patch: Partial<GroupDraft>) => {
    setGroups((arr) => arr.map((g) => (g.id === id ? { ...g, ...patch } : g)));
  };
  /**
   * Borra un grupo. Las piezas e insumos asignados a ese grupo quedan
   * con un `groupId` huérfano — el builder los recoge en el "grupo
   * adicional" al guardar (Fase 2). El primer grupo nunca se borra:
   * siempre hay al menos uno.
   */
  const removeGroup = (id: string) => {
    if (id === groups[0]?.id) return;
    setGroups((arr) => arr.filter((g) => g.id !== id));
  };

  // Tier activa según la cantidad — solo para modo keychain. Si no cae
  // dentro de la grilla, devuelve null y deshabilitamos el submit.
  // La cantidad de keychain siempre vive en el primer (y único) grupo.
  const activeKeychainTier = isKeychain
    ? (keychainTiers.find(
        (t) => Number(quantity) >= t.minQty && (t.maxQty == null || Number(quantity) <= t.maxQty),
      ) ?? null)
    : null;

  const [preview, setPreview] = useState<Preview | 'loading' | 'error' | null>(null);
  /**
   * Desglose por grupo del preview (solo en multi-grupo). Cuando hay un
   * único item este state queda en `null` y se muestra el card
   * unitario clásico. Cuando hay 2+ items, la UI muestra una tabla con
   * una fila por grupo en lugar del card unitario.
   */
  const [groupPreviews, setGroupPreviews] = useState<GroupPreviewRow[] | null>(null);
  const [matrix, setMatrix] = useState<KeychainMatrix | 'loading' | 'error' | null>(null);
  const [saving, setSaving] = useState(false);

  // El payload que se manda al backend es el MISMO tipo que valida el
  // controller (@tienda3d/shared). Antes se re-declaraba a mano acá: si el
  // backend agregaba un campo, esto seguía compilando y el campo nunca llegaba.
  type AdhocItemPayload = Extract<QuoteItemInputDto, { type: 'ADHOC' }>;

  /**
   * Particiona el state del form en N items ADHOC, uno por grupo.
   *
   * Reglas:
   * - Solo se incluyen grupos con contenido: al menos una pieza, un insumo
   *   o, en la cotización a medida, minutos de armado o de gestión (F27·12).
   * - Las piezas / insumos cuyo `groupId` apunta a un grupo que ya no
   *   existe (porque el vendedor lo borró) caen en un "Grupo Adicional"
   *   final.
   * - El `designMinutes` global se asigna **solo al primer item con
   *   contenido**. Los demás llevan 0 — diseño es trabajo único del
   *   proyecto, no se facturará N veces.
   * - Un servicio se cotiza sin piezas (F27·1, D34): en la cotización a
   *   medida, una fila de pieza sin gramos ni minutos no se manda, y si
   *   ningún grupo tiene piezas, insumos ni mano de obra pero hay diseño, el
   *   primer grupo sale solo con el cargo de diseño.
   * - En modo single-group (default), el comportamiento es idéntico a
   *   la implementación anterior: 1 item con `description` del form.
   * - En multi-group, cada item usa el `name` del grupo como descripción.
   */
  const buildItems = (): AdhocItemPayload[] => {
    const groupIds = new Set(groups.map((g) => g.id));
    const piecesByGroup = new Map<string, PieceDraft[]>();
    const orphanPieces: PieceDraft[] = [];
    for (const p of pieces) {
      if (!p.filamentId) continue;
      if (!isKeychain && isBlankPiece(p)) continue;
      if (groupIds.has(p.groupId)) {
        const arr = piecesByGroup.get(p.groupId) ?? [];
        arr.push(p);
        piecesByGroup.set(p.groupId, arr);
      } else {
        orphanPieces.push(p);
      }
    }
    const materialsByGroup = new Map<string, MaterialDraft[]>();
    const orphanMaterials: MaterialDraft[] = [];
    for (const m of materials) {
      if (!m.materialId) continue;
      if (groupIds.has(m.groupId)) {
        const arr = materialsByGroup.get(m.groupId) ?? [];
        arr.push(m);
        materialsByGroup.set(m.groupId, arr);
      } else {
        orphanMaterials.push(m);
      }
    }

    const toPiece = (p: PieceDraft) => ({
      name: p.name,
      grams: Number(p.grams || '0'),
      printMinutes: Number(p.printMinutes || '0'),
      filamentId: p.filamentId,
    });

    const buildOne = (
      desc: string,
      qty: number,
      pcs: PieceDraft[],
      mts: MaterialDraft[],
      asm: string,
      mgmt: string,
      designForThis: number,
    ): AdhocItemPayload => {
      // En keychain separamos las piezas por scope: BATCH → `pieces` (tanda),
      // INDIVIDUAL → `individualPieces` (base de la escala 1-4). En ADHOC libre
      // todas van a `pieces`.
      const batchPieces = isKeychain ? pcs.filter((p) => p.scope !== 'INDIVIDUAL') : pcs;
      const individualPieces = isKeychain ? pcs.filter((p) => p.scope === 'INDIVIDUAL') : [];
      return {
        type: 'ADHOC',
        description: desc,
        quantity: qty,
        payload: {
          pieces: batchPieces.map(toPiece),
          ...(isKeychain ? { individualPieces: individualPieces.map(toPiece) } : {}),
          materials: mts.map((m) => ({
            materialId: m.materialId,
            quantity: Number(m.quantity || '1'),
          })),
          assemblyMinutes: Number(asm || '0'),
          managementMinutes: Number(mgmt || '0'),
          designMinutes: designForThis,
          ...(isKeychain ? { templateKind: 'KEYCHAIN' as const } : {}),
        },
      };
    };

    const designTotal = Number(designMinutes || '0');
    const items: AdhocItemPayload[] = [];
    let designAssigned = false;

    // En single-group (1 grupo, ningún ítem huérfano) usamos la
    // `description` del form para preservar el flujo histórico. En
    // multi-group cada item lleva el nombre de su grupo.
    const isSingleGroup =
      groups.length === 1 && orphanPieces.length === 0 && orphanMaterials.length === 0;
    const descFor = (g: GroupDraft) =>
      isSingleGroup
        ? description || (isKeychain ? 'Llavero personalizado' : 'Pieza a medida')
        : g.name || `Grupo`;

    for (const g of groups) {
      const gPieces = piecesByGroup.get(g.id) ?? [];
      const gMaterials = materialsByGroup.get(g.id) ?? [];
      if (gPieces.length === 0 && gMaterials.length === 0 && !hasLabor(g)) continue;
      const designForThis = designAssigned ? 0 : designTotal;
      designAssigned = true;
      items.push(
        buildOne(
          descFor(g),
          Number(g.quantity || '1'),
          gPieces,
          gMaterials,
          g.assemblyMinutes,
          g.managementMinutes,
          designForThis,
        ),
      );
    }

    if (orphanPieces.length > 0 || orphanMaterials.length > 0) {
      const designForThis = designAssigned ? 0 : designTotal;
      designAssigned = true;
      items.push(
        buildOne('Grupo Adicional', 1, orphanPieces, orphanMaterials, '0', '0', designForThis),
      );
    }

    // Solo diseño (F27·1): un diseño se cotiza sin inventar una pieza impresa.
    if (!isKeychain && !designAssigned && designTotal > 0) {
      const g = groups[0]!;
      items.push(
        buildOne(
          descFor(g),
          Number(g.quantity || '1'),
          [],
          [],
          g.assemblyMinutes,
          g.managementMinutes,
          designTotal,
        ),
      );
    }

    return items;
  };

  const calc = async () => {
    setPreview('loading');
    setGroupPreviews(null);
    if (isKeychain) setMatrix('loading');
    try {
      const items = buildItems();
      if (items.length === 0) {
        setPreview('error');
        if (isKeychain) setMatrix(null);
        toast.error(
          'Cargá al menos una pieza, un insumo o tiempo de armado, gestión o diseño para calcular el precio.',
        );
        return;
      }
      // Multi-grupo: hacemos N llamadas en paralelo. Guardamos el
      // resultado por grupo (para la tabla desglosada) y la suma para el
      // total general.
      const results = await Promise.all(
        items.map((item) =>
          api<Preview>('/quotes/preview-item', {
            method: 'POST',
            body: {
              channelId,
              customerId: customerId || null,
              item,
            },
          }),
        ),
      );
      const summed = results.reduce<Preview>(
        (acc, r) => ({
          unitCost: addKnown(acc.unitCost, r.unitCost),
          unitPrice: acc.unitPrice + r.unitPrice,
          unitProfit: addKnown(acc.unitProfit, r.unitProfit),
          lineTotal: acc.lineTotal + r.lineTotal,
          designSurcharge: acc.designSurcharge + r.designSurcharge,
        }),
        { unitCost: 0, unitPrice: 0, unitProfit: 0, lineTotal: 0, designSurcharge: 0 },
      );
      setPreview(summed);
      // Si hay 2+ items, exponemos el desglose por grupo. Para 1 item
      // mantenemos el card unitario clásico (groupPreviews = null).
      if (items.length > 1) {
        setGroupPreviews(
          items.map((item, idx) => ({
            description: item.description,
            quantity: item.quantity,
            preview: results[idx]!,
          })),
        );
      }

      // En modo keychain, la matriz comparativa solo aplica si hay un
      // único item (las tiers son sobre un payload de keychain unitario).
      if (isKeychain && items.length === 1) {
        try {
          const m = await api<KeychainMatrix>('/quotes/keychain-matrix', {
            method: 'POST',
            body: {
              channelId,
              customerId: customerId || null,
              payload: items[0]!.payload,
            },
          });
          setMatrix(m);
        } catch {
          setMatrix('error');
        }
      } else if (isKeychain) {
        setMatrix(null);
      }
    } catch (err) {
      setPreview('error');
      if (isKeychain) setMatrix('error');
      handleApiError(err, { fallback: 'Error al calcular' });
    }
  };

  const submit = async () => {
    setSaving(true);
    try {
      const items = buildItems();
      if (items.length === 0) {
        toast.error(
          'Necesitás al menos una pieza, un insumo o tiempo de armado, gestión o diseño para cotizar.',
        );
        setSaving(false);
        return;
      }
      const created = await api<{ id: string }>('/quotes', {
        method: 'POST',
        body: {
          customerId: customerId || null,
          customerName: customer.name,
          customerEmail: customer.email || null,
          customerPhone: customer.phone || null,
          customerNotes: customer.notes || null,
          channelId,
          withInvoice: !withoutInvoice,
          notes: notes || null,
          discount: Number(discount || '0'),
          items,
          ...(fromRequest && { webQuoteRequestId: fromRequest.id }),
        },
      });
      toast.success(
        items.length === 1
          ? 'Cotización a medida creada.'
          : `Cotización creada con ${items.length} items.`,
      );
      router.replace(`/cotizaciones/${created.id}`);
    } catch (err) {
      handleApiError(err);
    } finally {
      setSaving(false);
    }
  };

  const setPiece = (idx: number, patch: Partial<PieceDraft>) => {
    setPieces((arr) => {
      const next = [...arr];
      next[idx] = { ...next[idx]!, ...patch };
      return next;
    });
  };
  const setMaterial = (idx: number, patch: Partial<MaterialDraft>) => {
    setMaterials((arr) => {
      const next = [...arr];
      next[idx] = { ...next[idx]!, ...patch };
      return next;
    });
  };

  const addPiece = (scope: 'INDIVIDUAL' | 'BATCH') =>
    setPieces((arr) => [
      ...arr,
      {
        name: 'Pieza',
        grams: '',
        printMinutes: '',
        filamentId: filaments[0]?.id ?? '',
        groupId: groups[0]?.id ?? DEFAULT_GROUP_ID,
        scope,
      },
    ]);

  // Render de una fila de pieza. Recibe el índice ABSOLUTO en `pieces` para que
  // setPiece/remove sigan operando por índice aunque haya dos secciones
  // filtradas por scope (individual / tanda) en modo keychain.
  const pieceRow = (p: PieceDraft, idx: number) => (
    <div key={idx} className="mb-2 grid gap-2 rounded border p-2 sm:grid-cols-12">
      <div className={hasMultipleGroups ? 'sm:col-span-3' : 'sm:col-span-4'}>
        <Label className="text-xs">Nombre</Label>
        <Input value={p.name} onChange={(e) => setPiece(idx, { name: e.target.value })} />
      </div>
      <div className="sm:col-span-2">
        <Label className="text-xs" required>
          Gramos
        </Label>
        <Input
          type="number"
          step="any"
          value={p.grams}
          onChange={(e) => setPiece(idx, { grams: e.target.value })}
        />
      </div>
      <div className="sm:col-span-2">
        <Label className="text-xs">Min impr.</Label>
        <Input
          type="number"
          step="any"
          value={p.printMinutes}
          onChange={(e) => setPiece(idx, { printMinutes: e.target.value })}
        />
      </div>
      <div className={hasMultipleGroups ? 'sm:col-span-2' : 'sm:col-span-3'}>
        <Label className="text-xs" required>
          Filamento
        </Label>
        <select
          value={p.filamentId}
          onChange={(e) => setPiece(idx, { filamentId: e.target.value })}
          className="flex h-10 w-full rounded-md border border-input bg-background px-2 py-2 text-sm"
        >
          {filaments.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
      </div>
      {hasMultipleGroups && (
        <div className="sm:col-span-2">
          <Label className="text-xs">Grupo</Label>
          <select
            value={p.groupId}
            onChange={(e) => setPiece(idx, { groupId: e.target.value })}
            className="flex h-10 w-full rounded-md border border-input bg-background px-2 py-2 text-sm"
          >
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="flex items-end justify-end sm:col-span-1">
        {/* A medida se puede quedar sin piezas (F27·1); el llavero conserva al menos una. */}
        {(!isKeychain || pieces.length > 1) && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setPieces((arr) => arr.filter((_, i) => i !== idx))}
          >
            <Trash2 className="h-4 w-4 text-destructive" />
          </Button>
        )}
      </div>
    </div>
  );

  const lineTotal = preview && typeof preview === 'object' ? preview.lineTotal : 0;
  const total = Math.max(lineTotal - Number(discount || '0'), 0);

  const qtyNumber = Number(quantity || '0');
  const isQtyValid = isKeychain
    ? Number.isInteger(qtyNumber) && qtyNumber >= 1 && activeKeychainTier != null
    : qtyNumber > 0;

  // Validación multi-grupo:
  //  - Cada grupo debe tener un nombre no vacío.
  //  - Cada grupo debe tener una cantidad válida (entero positivo).
  //  - Al menos un grupo (incluyendo el grupo adicional) debe tener
  //    contenido (pieza con filamento, insumo o minutos de armado o de
  //    gestión), o haber tiempo de diseño: un servicio se cotiza sin piezas
  //    (F27·1 y F27·12, D34) y, si no hay nada más, el diseño sale en el
  //    primer grupo.
  const hasDesign = !isKeychain && Number(designMinutes || '0') > 0;
  const groupIds = new Set(groups.map((g) => g.id));
  const groupHasContent = (g: GroupDraft) =>
    pieces.some((p) => p.groupId === g.id && p.filamentId && Number(p.grams || '0') > 0) ||
    materials.some((m) => m.groupId === g.id && m.materialId) ||
    hasLabor(g);
  const orphanHasContent =
    pieces.some((p) => !groupIds.has(p.groupId) && p.filamentId && Number(p.grams || '0') > 0) ||
    materials.some((m) => !groupIds.has(m.groupId) && m.materialId);
  const groupIsComplete = (g: GroupDraft) =>
    g.name.trim().length > 0 && Number(g.quantity || '0') > 0;
  const groupsValid = hasMultipleGroups
    ? groups.every((g) => !groupHasContent(g) || groupIsComplete(g)) && // los vacíos se filtran
      (groups.some((g) => groupHasContent(g)) ||
        orphanHasContent ||
        (hasDesign && groupIsComplete(firstGroup)))
    : pieces.some((p) => p.filamentId && Number(p.grams || '0') > 0) ||
      materials.some((m) => m.materialId) ||
      hasLabor(firstGroup) ||
      hasDesign;

  // Llavero personalizado (F24·1): el lote se arma en tandas completas y sueltos. Las
  // piezas individuales son obligatorias (dan el precio de los sueltos) y las de la
  // tanda hacen falta desde la primera tanda.
  const keychainBatches = isKeychain ? Math.floor(qtyNumber / batchSize) : 0;
  const keychainLoose = isKeychain ? qtyNumber - keychainBatches * batchSize : 0;
  const hasScopedPiece = (scope: PieceDraft['scope']) =>
    pieces.some((p) => p.scope === scope && p.filamentId && Number(p.grams || '0') > 0);
  const keychainPiecesIssue = !isKeychain
    ? null
    : !hasScopedPiece('INDIVIDUAL')
      ? 'Cargá las piezas de un llavero individual: definen el precio de los sueltos.'
      : keychainBatches > 0 && !hasScopedPiece('BATCH')
        ? `Cargá las piezas de la tanda: con ${batchSize} o más llaveros se cobran tandas.`
        : null;

  const isFormValid =
    customer.name.trim().length > 0 &&
    keychainPiecesIssue == null &&
    (hasMultipleGroups ? groupsValid : isQtyValid && description.trim().length > 0 && groupsValid);

  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <div className="space-y-4 lg:col-span-2">
        {initialState && (
          <div className="rounded-md border border-primary/30 bg-primary/5 p-3 text-sm">
            📋 Precargado desde otra cotización. Revisá los valores y editá lo que necesites antes
            de guardar — se crea una <strong>cotización nueva</strong> con precios recalculados.
            {prefillNotice && prefillNotice.length > 0 && (
              <ul className="mt-2 list-disc pl-5 text-xs text-destructive">
                {prefillNotice.map((n, i) => (
                  <li key={i}>{n}</li>
                ))}
              </ul>
            )}
          </div>
        )}
        <Card>
          <CardHeader>
            <CardTitle>Cliente</CardTitle>
            {selectedCustomer && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                <span className="inline-flex rounded-md bg-secondary px-2 py-0.5 text-xs font-medium text-secondary-foreground">
                  {selectedCustomer.type === 'WHOLESALE'
                    ? 'Mayorista'
                    : selectedCustomer.type === 'CONSIGNMENT'
                      ? 'Consignación'
                      : selectedCustomer.type === 'SPECIAL'
                        ? 'Especial'
                        : 'Estándar'}
                </span>
                {selectedCustomer.skipChannelCommission && (
                  <span className="inline-flex rounded-md bg-emerald-500/10 px-2 py-0.5 text-xs text-emerald-700 dark:text-emerald-300">
                    Sin comisión
                  </span>
                )}
                {selectedCustomer.skipMarketing && (
                  <span className="inline-flex rounded-md bg-emerald-500/10 px-2 py-0.5 text-xs text-emerald-700 dark:text-emerald-300">
                    Sin marketing
                  </span>
                )}
                {selectedCustomer.skipRegime && (
                  <span className="inline-flex rounded-md bg-emerald-500/10 px-2 py-0.5 text-xs text-emerald-700 dark:text-emerald-300">
                    Sin régimen
                  </span>
                )}
              </div>
            )}
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2">
            {customers.length > 0 && (
              <div className="sm:col-span-2">
                <Field label="Cliente registrado (opcional)">
                  <select
                    value={customerId}
                    onChange={(e) => onCustomerChange(e.target.value)}
                    className="flex h-10 w-full rounded-md border border-input bg-background px-2 py-2 text-sm"
                  >
                    <option value="">— Sin cliente registrado (walk-in) —</option>
                    {customers.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
            )}
            <Field label="Cliente" required>
              <Input
                value={customer.name}
                onChange={(e) => setCustomer({ ...customer, name: e.target.value })}
                disabled={!!selectedCustomer}
              />
            </Field>
            <Field label="Email">
              <Input
                type="email"
                value={customer.email}
                onChange={(e) => setCustomer({ ...customer, email: e.target.value })}
              />
            </Field>
            <Field label="Teléfono">
              <Input
                value={customer.phone}
                onChange={(e) => setCustomer({ ...customer, phone: e.target.value })}
              />
            </Field>
            <Field label="Validez">
              <p className="flex h-10 items-center text-sm text-muted-foreground">
                15 días hábiles desde la emisión
              </p>
            </Field>
            <Field label="Descuento ($)">
              <Input
                type="number"
                step="any"
                value={discount}
                onChange={(e) => setDiscount(e.target.value)}
              />
            </Field>
            {efectivoId && (
              <div className="sm:col-span-2 rounded-md border bg-muted/20 p-3">
                <Checkbox
                  label="Operación sin factura"
                  checked={withoutInvoice}
                  onChange={(e) => {
                    setWithoutInvoice(e.target.checked);
                    setPreview(null); // invalida preview previa
                    setGroupPreviews(null);
                  }}
                />
                <p className="mt-1 text-xs text-muted-foreground">
                  {withoutInvoice
                    ? 'Aplica el canal Efectivo (sin IVA ni régimen).'
                    : 'Aplica el canal Venta Directa (con régimen unificado).'}
                </p>
              </div>
            )}
            <div className="sm:col-span-2">
              <Field label="Notas">
                <Input value={notes} onChange={(e) => setNotes(e.target.value)} />
              </Field>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <Zap className="h-4 w-4" /> Pieza / servicio a cotizar
                </CardTitle>
                <CardDescription>
                  {hasMultipleGroups
                    ? 'Cada grupo se cotiza como un item separado en la cotización. Un grupo puede no tener componentes impresos si tiene insumos o minutos de armado o de gestión.'
                    : isKeychain
                      ? 'Una pieza con uno o varios componentes impresos.'
                      : 'Una pieza con uno o varios componentes impresos. Para un servicio, como un diseño, una reparación o un armado, no hacen falta componentes: alcanza con insumos, tiempo de diseño o solo minutos de armado o de gestión.'}
                </CardDescription>
              </div>
              {!isKeychain && (
                <Button variant="outline" size="sm" onClick={addGroup}>
                  <Plus className="h-3 w-3" /> Agregar grupo
                </Button>
              )}
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-12">
              <div className={hasMultipleGroups ? 'sm:col-span-12' : 'sm:col-span-9'}>
                <Field label="Descripción" required>
                  <Input
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Llavero personalizado"
                  />
                </Field>
              </div>
              {!hasMultipleGroups && (
                <div className="sm:col-span-3">
                  <Field label="Cantidad" required>
                    <Input
                      type="number"
                      min="1"
                      step="1"
                      value={quantity}
                      onChange={(e) => setQuantity(e.target.value)}
                    />
                  </Field>
                </div>
              )}
            </div>

            {hasMultipleGroups && (
              <div className="space-y-2">
                <p className="text-sm font-medium">Grupos</p>
                <div className="space-y-2">
                  {groups.map((g, idx) => (
                    <div
                      key={g.id}
                      className="grid gap-2 rounded-md border bg-muted/20 p-3 sm:grid-cols-12"
                    >
                      <div className="sm:col-span-4">
                        <Label className="text-xs">Nombre del grupo</Label>
                        <Input
                          value={g.name}
                          onChange={(e) => updateGroup(g.id, { name: e.target.value })}
                          placeholder={`Grupo ${idx + 1}`}
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <Label className="text-xs" required>
                          Cantidad
                        </Label>
                        <Input
                          type="number"
                          min="1"
                          value={g.quantity}
                          onChange={(e) => updateGroup(g.id, { quantity: e.target.value })}
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <Label className="text-xs">Armado (min)</Label>
                        <Input
                          type="number"
                          value={g.assemblyMinutes}
                          onChange={(e) => updateGroup(g.id, { assemblyMinutes: e.target.value })}
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <Label className="text-xs">Gestión (min)</Label>
                        <Input
                          type="number"
                          value={g.managementMinutes}
                          onChange={(e) => updateGroup(g.id, { managementMinutes: e.target.value })}
                        />
                      </div>
                      <div className="flex items-end justify-end sm:col-span-2">
                        {idx > 0 && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => removeGroup(g.id)}
                            title="Eliminar grupo"
                          >
                            <Trash2 className="h-4 w-4 text-destructive" />
                          </Button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
                <p className="text-xs text-muted-foreground">
                  Las piezas e insumos huérfanos (asignados a un grupo que ya no existe) caen en un
                  &ldquo;Grupo adicional&rdquo; automático al guardar.
                </p>
              </div>
            )}
            {isKeychain && activeKeychainTier && (
              <div className="flex flex-wrap items-center gap-2 rounded-md bg-secondary px-3 py-2 text-xs">
                <span className="font-medium">
                  Escala aplicada:{' '}
                  {activeKeychainTier.maxQty == null
                    ? `${activeKeychainTier.minQty}+`
                    : `${activeKeychainTier.minQty}-${activeKeychainTier.maxQty}`}
                </span>
                <span className="text-muted-foreground">
                  {canSeeMargins && <>Markup {activeKeychainTier.markupPct}% · </>}
                  {keychainBatches === 0
                    ? 'todos sueltos, al precio individual'
                    : `${keychainBatches} ${keychainBatches === 1 ? 'tanda' : 'tandas'} de ${batchSize}` +
                      (keychainLoose > 0
                        ? ` + ${keychainLoose} ${keychainLoose === 1 ? 'suelto' : 'sueltos'}`
                        : '')}
                </span>
              </div>
            )}
            {isKeychain && !activeKeychainTier && qtyNumber > 0 && (
              <p className="text-xs text-destructive">
                La cantidad {qtyNumber} no cae en ninguna escala. Ingresá un entero ≥ 1.
              </p>
            )}

            {isKeychain ? (
              <>
                <div>
                  <div className="mb-2 flex items-center justify-between">
                    <div>
                      <p className="text-sm font-medium">Piezas — producto individual</p>
                      <p className="text-xs text-muted-foreground">
                        Piezas para imprimir 1 llavero (obligatorias). Dan el precio de los llaveros
                        sueltos, los que no completan una tanda.
                      </p>
                    </div>
                    <Button variant="outline" size="sm" onClick={() => addPiece('INDIVIDUAL')}>
                      <Plus className="h-3 w-3" /> Componente
                    </Button>
                  </div>
                  {pieces
                    .map((p, idx) => ({ p, idx }))
                    .filter(({ p }) => p.scope === 'INDIVIDUAL')
                    .map(({ p, idx }) => pieceRow(p, idx))}
                  {pieces.every((p) => p.scope !== 'INDIVIDUAL') && (
                    <p className="text-xs text-muted-foreground">Sin piezas individuales.</p>
                  )}
                </div>
                <div>
                  <div className="mb-2 flex items-center justify-between">
                    <div>
                      <p className="text-sm font-medium">Piezas — tanda (placa de {batchSize})</p>
                      <p className="text-xs text-muted-foreground">
                        La placa entera de {batchSize} llaveros. Da el precio de cada tanda
                        completa, con insumos, armado y gestión por cada llavero de la tanda.
                      </p>
                    </div>
                    <Button variant="outline" size="sm" onClick={() => addPiece('BATCH')}>
                      <Plus className="h-3 w-3" /> Componente
                    </Button>
                  </div>
                  {pieces
                    .map((p, idx) => ({ p, idx }))
                    .filter(({ p }) => p.scope === 'BATCH')
                    .map(({ p, idx }) => pieceRow(p, idx))}
                  {pieces.every((p) => p.scope !== 'BATCH') && (
                    <p className="text-xs text-muted-foreground">Sin piezas de tanda.</p>
                  )}
                </div>
              </>
            ) : (
              <div>
                <div className="mb-2 flex items-center justify-between">
                  <p className="text-sm font-medium">Componentes impresos</p>
                  <Button variant="outline" size="sm" onClick={() => addPiece('INDIVIDUAL')}>
                    <Plus className="h-3 w-3" /> Componente
                  </Button>
                </div>
                {pieces.length === 0 && (
                  <p className="text-xs text-muted-foreground">Sin componentes impresos.</p>
                )}
                {pieces.map((p, idx) => pieceRow(p, idx))}
              </div>
            )}

            <div>
              <div className="mb-2 flex items-center justify-between">
                <p className="text-sm font-medium">Insumos extra{perUnitSuffix}</p>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    setMaterials((arr) => [
                      ...arr,
                      {
                        materialId: nonFilaments[0]?.id ?? '',
                        quantity: '1',
                        groupId: groups[0]?.id ?? DEFAULT_GROUP_ID,
                      },
                    ])
                  }
                >
                  <Plus className="h-3 w-3" /> Insumo
                </Button>
              </div>
              {materials.length === 0 && (
                <p className="text-xs text-muted-foreground">Sin insumos extra.</p>
              )}
              {materials.map((m, idx) => (
                <div key={idx} className="mb-2 grid gap-2 rounded border p-2 sm:grid-cols-12">
                  <div className={hasMultipleGroups ? 'sm:col-span-5' : 'sm:col-span-7'}>
                    <Label className="text-xs" required>
                      Insumo
                    </Label>
                    <select
                      value={m.materialId}
                      onChange={(e) => setMaterial(idx, { materialId: e.target.value })}
                      className="flex h-10 w-full rounded-md border border-input bg-background px-2 py-2 text-sm"
                    >
                      {nonFilaments.map((mt) => (
                        <option key={mt.id} value={mt.id}>
                          {mt.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className={hasMultipleGroups ? 'sm:col-span-2' : 'sm:col-span-3'}>
                    <Label className="text-xs" required>
                      Cantidad
                    </Label>
                    <Input
                      type="number"
                      step="any"
                      value={m.quantity}
                      onChange={(e) => setMaterial(idx, { quantity: e.target.value })}
                    />
                  </div>
                  {hasMultipleGroups && (
                    <div className="sm:col-span-3">
                      <Label className="text-xs">Grupo</Label>
                      <select
                        value={m.groupId}
                        onChange={(e) => setMaterial(idx, { groupId: e.target.value })}
                        className="flex h-10 w-full rounded-md border border-input bg-background px-2 py-2 text-sm"
                      >
                        {groups.map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div className="flex items-end sm:col-span-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setMaterials((arr) => arr.filter((_, i) => i !== idx))}
                    >
                      <Trash2 className="h-4 w-4 text-destructive" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>

            {/* En multi-grupo los tiempos de armado/gestión viven en cada
                grupo (arriba). Acá solo queda el cargo de diseño, que es
                global al proyecto (un solo modelo, se cobra una vez). */}
            <div className={hasMultipleGroups ? '' : 'grid gap-3 sm:grid-cols-3'}>
              {!hasMultipleGroups && (
                <>
                  <Field label={`Tiempo de armado (min)${perUnitSuffix}`}>
                    <Input
                      type="number"
                      value={assemblyMinutes}
                      onChange={(e) => setAssemblyMinutes(e.target.value)}
                    />
                  </Field>
                  <Field label={`Tiempo de gestión (min)${perUnitSuffix}`}>
                    <Input
                      type="number"
                      value={managementMinutes}
                      onChange={(e) => setManagementMinutes(e.target.value)}
                    />
                  </Field>
                </>
              )}
              <Field label="Tiempo de diseño (min)">
                <Input
                  type="number"
                  value={designMinutes}
                  onChange={(e) => setDesignMinutes(e.target.value)}
                />
              </Field>
            </div>
            {Number(designMinutes || '0') > 0 && (
              <p className="text-xs text-muted-foreground">
                El cargo de diseño se suma una sola vez a la línea (no escala con la cantidad).
                Tarifa configurable en Parámetros → &ldquo;Hora de diseño 3D&rdquo;.
              </p>
            )}
          </CardContent>
        </Card>

        <div className="flex justify-between gap-2">
          {keychainPiecesIssue && (
            <p className="mr-auto text-xs text-destructive">{keychainPiecesIssue}</p>
          )}
          <Button variant="outline" onClick={calc} disabled={keychainPiecesIssue != null}>
            Calcular precio
          </Button>
          <Button onClick={submit} disabled={!isFormValid || saving}>
            {saving ? <Spinner size="sm" /> : <Save className="h-4 w-4" />}
            {saving ? 'Guardando…' : 'Crear cotización'}
          </Button>
        </div>
      </div>

      <div className="space-y-4 lg:sticky lg:top-20 lg:self-start">
        <Card>
          <CardHeader>
            <CardTitle>Precio</CardTitle>
            <CardDescription>
              {withoutInvoice ? 'Aplicado al canal Efectivo.' : 'Aplicado a Venta Directa.'}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {preview === null && (
              <p className="text-muted-foreground">
                Click en &ldquo;Calcular precio&rdquo; para previsualizar.
              </p>
            )}
            {preview === 'loading' && <p className="text-muted-foreground">Calculando…</p>}
            {preview === 'error' && <p className="text-destructive">No se pudo calcular.</p>}
            {preview && typeof preview === 'object' && (
              <>
                <PricingWarnings warnings={preview.warnings} className="mb-1" />
                {groupPreviews && groupPreviews.length > 1 ? (
                  <div className="space-y-2">
                    <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                      Desglose por grupo
                    </p>
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b text-left text-[10px] uppercase tracking-wider text-muted-foreground">
                          <th className="py-1 pr-2 font-medium">Grupo</th>
                          <th className="py-1 pr-2 font-medium text-right">Cant.</th>
                          <th className="py-1 pr-2 font-medium text-right">Unitario</th>
                          <th className="py-1 pr-0 font-medium text-right">Subtotal</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {groupPreviews.map((row, idx) => (
                          <tr key={idx}>
                            <td className="py-1 pr-2">{row.description}</td>
                            <td className="py-1 pr-2 text-right font-mono">{row.quantity}</td>
                            <td className="py-1 pr-2 text-right font-mono">
                              {formatMoney(row.preview.unitPrice)}
                            </td>
                            <td className="py-1 pr-0 text-right font-mono font-semibold">
                              {formatMoney(row.preview.lineTotal)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <>
                    {canSeeMargins && preview.unitCost != null && (
                      <Row label="Costo unitario" value={formatMoney(preview.unitCost)} />
                    )}
                    {preview.keychain && preview.keychain.batches > 0 && (
                      <Row
                        label={`Tandas de ${preview.keychain.batchSize} (escala ${preview.keychain.scaleLabel})`}
                        value={`${preview.keychain.batches} × ${formatMoney(preview.keychain.batchPrice ?? 0)}`}
                      />
                    )}
                    {preview.keychain && preview.keychain.loose > 0 && (
                      <Row
                        label="Llaveros sueltos (precio individual)"
                        value={`${preview.keychain.loose} × ${formatMoney(preview.keychain.individualPrice)}`}
                      />
                    )}
                    <Row
                      label={preview.keychain ? 'Precio promedio por llavero' : 'Precio unitario'}
                      value={formatMoney(preview.unitPrice)}
                    />
                    {canSeeMargins && preview.unitProfit != null && (
                      <div className="flex justify-between rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-1">
                        <span className="text-emerald-700 dark:text-emerald-300">
                          Ganancia / unidad
                        </span>
                        <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-300">
                          {formatMoney(preview.unitProfit)}
                        </span>
                      </div>
                    )}
                    <Row label="Cantidad" value={quantity} />
                  </>
                )}
                {preview.designSurcharge > 0 && (
                  <Row label="Cargo único de diseño" value={formatMoney(preview.designSurcharge)} />
                )}
                <div className="flex justify-between border-t pt-2">
                  <span className="text-muted-foreground">Subtotal</span>
                  <span className="font-mono">{formatMoney(preview.lineTotal)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Descuento</span>
                  <span className="font-mono">- {formatMoney(Number(discount || '0'))}</span>
                </div>
                <div className="flex justify-between border-t pt-2">
                  <span className="font-medium">Total</span>
                  <span className="font-mono font-semibold">{formatMoney(total)}</span>
                </div>
              </>
            )}
          </CardContent>
        </Card>

        {isKeychain && matrix != null && (
          <Card>
            <CardHeader>
              <CardTitle>Precios por escala</CardTitle>
              <CardDescription>
                Las tandas de {batchSize} van al precio de la escala de la cantidad total; lo que no
                completa una tanda, al precio de un llavero suelto.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {matrix === 'loading' && <p className="text-sm text-muted-foreground">Calculando…</p>}
              {matrix === 'error' && (
                <p className="text-sm text-destructive">No se pudo cargar la tabla.</p>
              )}
              {typeof matrix === 'object' && (
                <>
                  <div className="mb-3 flex justify-between text-xs">
                    <span className="text-muted-foreground">Llavero suelto (escala 1-4)</span>
                    <span className="font-mono font-semibold">
                      {formatMoney(matrix.individualPrice)}
                    </span>
                  </div>
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b text-left uppercase tracking-wider text-muted-foreground">
                        <th className="py-1.5 pr-2 font-medium">Escala</th>
                        <th className="py-1.5 pr-0 font-medium text-right">
                          Tanda de {matrix.batchSize}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {matrix.tiers.map((row) => (
                        <tr
                          key={row.tierId}
                          className={
                            activeKeychainTier?.id === row.tierId ? 'bg-primary/10 font-medium' : ''
                          }
                        >
                          <td className="py-1.5 pr-2 font-mono">{row.tierLabel}</td>
                          <td className="py-1.5 pr-0 text-right font-mono font-semibold">
                            {row.batchPrice == null ? '—' : formatMoney(row.batchPrice)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </>
              )}
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}

function Field({
  label,
  children,
  required,
}: {
  label: string;
  children: React.ReactNode;
  required?: boolean;
}) {
  return (
    <div className="space-y-1.5">
      <Label required={required}>{label}</Label>
      {children}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-2">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-mono">{value}</span>
    </div>
  );
}
