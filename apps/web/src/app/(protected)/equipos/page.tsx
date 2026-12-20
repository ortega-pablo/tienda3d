import { api } from '@/lib/api-server';
import { hasPermission, requirePermission } from '@/lib/auth';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { MachinesList, type MachineDto } from './machines-list';

interface MachineHour {
  machineId: string | null;
  machineName: string | null;
  depreciationPerHour: number;
  energyPerHour: number;
  maintenancePerHour: number;
  total: number;
}

export default async function MachinesPage() {
  const user = await requirePermission('machine:read');
  // El costo de los equipos y la hora-máquina piden "Ver costos y márgenes"
  // (F25·8): sin él, la API no los manda.
  const canSeeMargins = hasPermission(user, 'pricing:margins:read');
  const [machines, hour] = await Promise.all([
    api<MachineDto[]>('/machines'),
    canSeeMargins ? api<MachineHour>('/machines/active/hour-cost') : Promise.resolve(null),
  ]);

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-3xl font-bold">Equipos</h1>
        <p className="text-muted-foreground">
          Configura las impresoras y selecciona cuál se usa para calcular la hora-máquina.
        </p>
      </header>

      <Card>
        <CardHeader>
          <CardTitle>Impresoras</CardTitle>
          <CardDescription>
            Solo una puede estar activa por vez. Activar una desactiva las demás automáticamente.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <MachinesList initialMachines={machines} initialHour={hour} />
        </CardContent>
      </Card>
    </div>
  );
}
