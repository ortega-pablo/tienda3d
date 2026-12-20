'use client';

import { useState } from 'react';
import {
  AUDIT_ENTITY_LABELS,
  auditEntityLabel,
  type AuditActorDto,
  type AuditLogDto,
} from '@tienda3d/shared';
import { api } from '@/lib/api-client';
import { formatDateTime } from '@/lib/format';
import { handleApiError } from '@/lib/handle-error';
import { Button } from '@/components/ui/button';

/** Las entidades que registra la auditoría, por nombre (F27·8). */
const ENTITY_OPTIONS = Object.entries(AUDIT_ENTITY_LABELS).sort(([, a], [, b]) =>
  a.localeCompare(b, 'es'),
);

const SELECT_CLASS = 'flex h-10 rounded-md border border-input bg-background px-2 text-sm';

export function AuditLogView({
  initialLogs,
  actors,
}: {
  initialLogs: AuditLogDto[];
  actors: AuditActorDto[];
}) {
  const [logs, setLogs] = useState(initialLogs);
  const [entity, setEntity] = useState<string>('');
  const [actorId, setActorId] = useState<string>('');
  const [loading, setLoading] = useState(false);

  const apply = async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ limit: '200' });
      if (entity) params.set('entity', entity);
      if (actorId) params.set('actorId', actorId);
      setLogs(await api<AuditLogDto[]>(`/audit?${params}`));
    } catch (err) {
      handleApiError(err);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1.5">
          <label htmlFor="audit-entity" className="text-xs font-medium">
            Entidad
          </label>
          <select
            id="audit-entity"
            value={entity}
            onChange={(e) => setEntity(e.target.value)}
            className={SELECT_CLASS}
          >
            <option value="">Todas</option>
            {ENTITY_OPTIONS.map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1.5">
          <label htmlFor="audit-actor" className="text-xs font-medium">
            Usuario
          </label>
          <select
            id="audit-actor"
            value={actorId}
            onChange={(e) => setActorId(e.target.value)}
            className={SELECT_CLASS}
          >
            <option value="">Todos</option>
            {actors.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} ({a.email})
              </option>
            ))}
          </select>
        </div>
        <Button onClick={apply} disabled={loading}>
          {loading ? 'Cargando…' : 'Aplicar filtro'}
        </Button>
      </div>

      <div className="overflow-x-auto rounded-md border">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b bg-muted/30 text-left text-xs uppercase tracking-wider text-muted-foreground">
              <th className="px-3 py-2 font-medium">Fecha</th>
              <th className="px-3 py-2 font-medium">Usuario</th>
              <th className="px-3 py-2 font-medium">Entidad</th>
              <th className="px-3 py-2 font-medium">Acción</th>
              <th className="px-3 py-2 font-medium">Antes</th>
              <th className="px-3 py-2 font-medium">Después</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {logs.map((l) => (
              <tr key={l.id}>
                <td className="px-3 py-2 text-xs text-muted-foreground">{formatDateTime(l.at)}</td>
                <td className="px-3 py-2 text-xs">{l.actorName ?? '—'}</td>
                <td className="px-3 py-2 text-xs">
                  <div>{auditEntityLabel(l.entity)}</div>
                  <div className="font-mono text-[10px] text-muted-foreground">{l.entityId}</div>
                </td>
                <td className="px-3 py-2 text-xs font-mono">{l.action}</td>
                <td className="px-3 py-2 text-xs font-mono text-muted-foreground">
                  <JsonPreview value={l.before} />
                </td>
                <td className="px-3 py-2 text-xs font-mono">
                  <JsonPreview value={l.after} />
                  {l.redacted && <RedactedNote />}
                </td>
              </tr>
            ))}
            {logs.length === 0 && (
              <tr>
                <td colSpan={6} className="px-3 py-6 text-center text-sm text-muted-foreground">
                  Sin eventos.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function JsonPreview({ value }: { value: unknown }) {
  if (value == null) return <span>—</span>;
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return (
    <span className="block max-w-[18rem] truncate" title={text}>
      {text}
    </span>
  );
}

/** A la entrada le faltan datos que el rol de quien mira no ve (F25·8). */
function RedactedNote() {
  return (
    <span
      className="mt-1 block font-sans text-[11px] text-muted-foreground"
      title="Los costos y markups los ve quien tiene «Ver costos y márgenes»; las notas internas de los productos, quien puede cambiar Parámetros."
    >
      Sin los datos que tu rol no ve.
    </span>
  );
}
