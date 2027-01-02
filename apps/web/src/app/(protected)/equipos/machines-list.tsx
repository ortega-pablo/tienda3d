'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Check, Plus, Power, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api-client';
import { handleApiError } from '@/lib/handle-error';
import { formatMoney, formatNumber } from '@/lib/format';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';
import { useConfirm } from '@/components/confirm-provider';
import { useHasPermission } from '@/components/user-provider';

/** El costo (adquisición, residual y mantenimiento) llega solo con "Ver costos y márgenes" (F25·8). */
export interface MachineDto {
  id: string;
  name: string;
  isActive: boolean;
  acquisitionCost?: number;
  residualValue?: number;
  usefulLifeHours: number;
  powerW: number;
  annualMaintenance?: number;
  annualUsageHours: number;
  notes: string | null;
}
interface MachineHour {
  total: number;
  depreciationPerHour: number;
  energyPerHour: number;
  maintenancePerHour: number;
  machineName: string | null;
}

const EMPTY: MachineDto = {
  id: '',
  name: '',
  isActive: false,
  acquisitionCost: 0,
  residualValue: 0,
  usefulLifeHours: 6000,
  powerW: 250,
  annualMaintenance: 0,
  annualUsageHours: 2000,
  notes: null,
};

const FIELDS: Array<{
  key: keyof Omit<MachineDto, 'id' | 'isActive' | 'notes' | 'name'>;
  label: string;
  suffix: string;
  /** Es costo: lo ve y lo carga solo quien tiene "Ver costos y márgenes" (F25·8). */
  cost?: boolean;
}> = [
  { key: 'acquisitionCost', label: 'Costo de adquisición', suffix: '$', cost: true },
  { key: 'residualValue', label: 'Valor residual', suffix: '$', cost: true },
  { key: 'usefulLifeHours', label: 'Vida útil', suffix: 'h' },
  { key: 'powerW', label: 'Consumo eléctrico', suffix: 'W' },
  { key: 'annualMaintenance', label: 'Mantenimiento anual', suffix: '$', cost: true },
  { key: 'annualUsageHours', label: 'Horas uso/año', suffix: 'h' },
];

export function MachinesList({
  initialMachines,
  initialHour,
}: {
  initialMachines: MachineDto[];
  /** Llega solo con "Ver costos y márgenes" (F25·8). */
  initialHour: MachineHour | null;
}) {
  const can = useHasPermission();
  const canWrite = can('machine:write');
  // El costo de los equipos pide "Ver costos y márgenes" (F25·8): sin él no se
  // muestra ni se manda, y un equipo nuevo, que se carga con su costo, no se crea.
  const canSeeCost = can('pricing:margins:read');
  const fields = FIELDS.filter((f) => canSeeCost || !f.cost);
  const router = useRouter();
  const confirm = useConfirm();
  const [machines, setMachines] = useState(initialMachines);
  const [editing, setEditing] = useState<MachineDto | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);

  const refresh = () => router.refresh();

  const startEdit = (m: MachineDto) => setEditing({ ...m });
  const startNew = () => setEditing({ ...EMPTY });

  const handleSave = async () => {
    if (!editing) return;
    setPendingId(editing.id || 'new');
    try {
      const payload = {
        name: editing.name,
        ...(canSeeCost
          ? {
              acquisitionCost: editing.acquisitionCost,
              residualValue: editing.residualValue,
              annualMaintenance: editing.annualMaintenance,
            }
          : {}),
        usefulLifeHours: editing.usefulLifeHours,
        powerW: editing.powerW,
        annualUsageHours: editing.annualUsageHours,
        notes: editing.notes,
      };
      if (editing.id) {
        const updated = await api<MachineDto>(`/machines/${editing.id}`, {
          method: 'PATCH',
          body: payload,
        });
        setMachines((list) => list.map((m) => (m.id === updated.id ? updated : m)));
        toast.success('Equipo actualizado.');
      } else {
        const created = await api<MachineDto>('/machines', { method: 'POST', body: payload });
        setMachines((list) => [...list, created]);
        toast.success('Equipo creado.');
      }
      setEditing(null);
      refresh();
    } catch (err) {
      handleApiError(err);
    } finally {
      setPendingId(null);
    }
  };

  const activate = async (id: string) => {
    setPendingId(id);
    try {
      await api(`/machines/${id}/activate`, { method: 'PATCH' });
      setMachines((list) => list.map((m) => ({ ...m, isActive: m.id === id })));
      toast.success('Equipo activado.');
      refresh();
    } catch (err) {
      handleApiError(err);
    } finally {
      setPendingId(null);
    }
  };

  const remove = async (id: string) => {
    const ok = await confirm({
      title: '¿Eliminar este equipo?',
      confirmLabel: 'Eliminar',
      variant: 'destructive',
    });
    if (!ok) return;
    setPendingId(id);
    try {
      await api(`/machines/${id}`, { method: 'DELETE' });
      setMachines((list) => list.filter((m) => m.id !== id));
      toast.success('Equipo eliminado.');
      refresh();
    } catch (err) {
      handleApiError(err);
    } finally {
      setPendingId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        {initialHour ? (
          <div className="rounded-md border bg-muted/30 px-4 py-3 text-sm">
            <span className="text-muted-foreground">Hora-máquina activa: </span>
            <span className="font-mono font-semibold">{formatMoney(initialHour.total)}</span>
            {initialHour.machineName && (
              <span className="text-muted-foreground"> · {initialHour.machineName}</span>
            )}
          </div>
        ) : (
          <span />
        )}
        {canWrite && canSeeCost && (
          <Button onClick={startNew}>
            <Plus className="h-4 w-4" />
            Nuevo equipo
          </Button>
        )}
      </div>

      <div className="grid gap-3">
        {machines.map((m) => (
          <div
            key={m.id}
            className={
              m.isActive
                ? 'flex flex-wrap items-center justify-between gap-3 rounded-lg border-2 border-primary bg-primary/5 p-4'
                : 'flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-4'
            }
          >
            <div>
              <div className="flex items-center gap-2">
                <span className="text-base font-semibold">{m.name}</span>
                {m.isActive && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-primary px-2 py-0.5 text-[10px] font-medium uppercase text-primary-foreground">
                    <Check className="h-3 w-3" /> activa
                  </span>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                {m.acquisitionCost != null && <>{formatMoney(m.acquisitionCost)} · </>}
                {formatNumber(m.powerW, 0)} W · {formatNumber(m.annualUsageHours, 0)} h/año
              </p>
            </div>
            <div className="flex gap-2">
              {canWrite && !m.isActive && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => activate(m.id)}
                  disabled={pendingId === m.id}
                >
                  <Power className="h-4 w-4" />
                  Activar
                </Button>
              )}
              {canWrite && (
                <Button variant="ghost" size="sm" onClick={() => startEdit(m)}>
                  Editar
                </Button>
              )}
              {canWrite && !m.isActive && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => remove(m.id)}
                  disabled={pendingId === m.id}
                  aria-label={`Eliminar ${m.name}`}
                >
                  <Trash2 className="h-4 w-4 text-destructive" />
                </Button>
              )}
            </div>
          </div>
        ))}
      </div>

      {editing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-foreground/40 p-4">
          <div className="w-full max-w-2xl rounded-lg border bg-card shadow-lg">
            <div className="space-y-4 p-6">
              <h2 className="text-lg font-semibold">
                {editing.id ? 'Editar equipo' : 'Nuevo equipo'}
              </h2>
              <div className="space-y-1.5">
                <Label htmlFor="name" required>
                  Nombre
                </Label>
                <Input
                  id="name"
                  value={editing.name}
                  onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                {fields.map((f) => (
                  <div key={f.key} className="space-y-1.5">
                    <Label htmlFor={f.key}>{f.label}</Label>
                    <div className="relative">
                      <Input
                        id={f.key}
                        type="number"
                        step="any"
                        value={editing[f.key]}
                        onChange={(e) =>
                          setEditing({ ...editing, [f.key]: Number(e.target.value) })
                        }
                        className="pr-10"
                      />
                      <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-xs text-muted-foreground">
                        {f.suffix}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="notes">Notas</Label>
                <Input
                  id="notes"
                  value={editing.notes ?? ''}
                  onChange={(e) => setEditing({ ...editing, notes: e.target.value || null })}
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button variant="outline" onClick={() => setEditing(null)}>
                  Cancelar
                </Button>
                <Button onClick={handleSave} disabled={!editing.name || pendingId !== null}>
                  {pendingId !== null && <Spinner size="sm" />}
                  {pendingId !== null ? 'Guardando…' : 'Guardar'}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
