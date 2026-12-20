import type { AuditActorDto, AuditLogDto } from '@tienda3d/shared';
import { api } from '@/lib/api-server';
import { requirePermission } from '@/lib/auth';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { AuditLogView } from './audit-log-view';

export default async function AuditPage() {
  await requirePermission('audit:read');
  const [logs, actors] = await Promise.all([
    api<AuditLogDto[]>('/audit?limit=200'),
    api<AuditActorDto[]>('/audit/actors'),
  ]);

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-3xl font-bold">Auditoría</h1>
        <p className="text-muted-foreground">
          Quién cambió qué y cuándo: clientes, usuarios, productos, insumos y sus precios,
          proveedores, canales, parámetros, permisos, cotizaciones, producción y la tienda.
        </p>
      </header>

      <Card>
        <CardHeader>
          <CardTitle>Últimos {logs.length} eventos</CardTitle>
          <CardDescription>Filtrá por entidad o por usuario para acotar.</CardDescription>
        </CardHeader>
        <CardContent>
          <AuditLogView initialLogs={logs} actors={actors} />
        </CardContent>
      </Card>
    </div>
  );
}
