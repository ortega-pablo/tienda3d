import { api } from '@/lib/api-server';
import { hasPermission, requirePermission } from '@/lib/auth';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { DatabaseBackupCard } from './database-backup-card';
import { ParametersForm } from './parameters-form';
import { MachineHourCard } from './machine-hour-card';

interface ParameterDto {
  key: string;
  value: string;
  description: string | null;
  updatedAt: string;
}
interface MachineHour {
  machineId: string | null;
  machineName: string | null;
  depreciationPerHour: number;
  energyPerHourRaw?: number;
  energyMarkupPct?: number;
  energyPerHour: number;
  maintenancePerHour: number;
  total: number;
}

export default async function ParametersPage() {
  const user = await requirePermission('parameter:read');
  // Los parámetros de costo y la hora-máquina piden "Ver costos y márgenes"
  // (F25·8): sin él, la API no los manda y la tarjeta no aparece.
  const canSeeMargins = hasPermission(user, 'pricing:margins:read');
  const [parameters, hour] = await Promise.all([
    api<ParameterDto[]>('/parameters'),
    canSeeMargins ? api<MachineHour>('/parameters/machine-hour') : Promise.resolve(null),
  ]);

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-3xl font-bold">Parámetros globales</h1>
        <p className="text-muted-foreground">
          {canSeeMargins
            ? 'Estos valores afectan el cálculo de costo de todos los productos. Cuando los modificás se recalcula la hora-máquina al instante.'
            : 'Estos valores afectan el precio de todos los productos. Los de costo los ve y los carga quien tiene el permiso «Ver costos y márgenes».'}
        </p>
      </header>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className={hour ? 'lg:col-span-2' : 'lg:col-span-3'}>
          <CardHeader>
            <CardTitle>Editar parámetros</CardTitle>
            <CardDescription>Cambios aplican inmediatamente al guardar.</CardDescription>
          </CardHeader>
          <CardContent>
            <ParametersForm initial={parameters} />
          </CardContent>
        </Card>

        {hour && <MachineHourCard initial={hour} />}
      </div>

      <DatabaseBackupCard />
    </div>
  );
}
