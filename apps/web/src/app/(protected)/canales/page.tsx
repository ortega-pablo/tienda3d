import { countLabel, LIST_NOUNS } from '@tienda3d/shared';
import { api } from '@/lib/api-server';
import { hasPermission, requirePermission } from '@/lib/auth';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ChannelsManager, type ChannelDto } from './channels-manager';
import { GlobalPricingCard } from './global-pricing-card';

interface ParameterDto {
  key: string;
  value: string;
}

export default async function ChannelsPage() {
  const user = await requirePermission('channel:read');
  // La comisión y el régimen son parámetros: sin parameter:read (el de solo
  // lectura, F25·1) no se piden y la tarjeta no aparece.
  const canReadParameters = hasPermission(user, 'parameter:read');
  const [channels, parameters] = await Promise.all([
    api<ChannelDto[]>('/channels'),
    canReadParameters ? api<ParameterDto[]>('/parameters') : Promise.resolve(null),
  ]);
  const param = (key: string) => Number(parameters?.find((p) => p.key === key)?.value ?? '0');

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-3xl font-bold">Canales de venta</h1>
        <p className="text-muted-foreground">
          La comisión de Venta Directa y el régimen unificado son globales. Cada canal sólo declara
          su comportamiento propio (tipo, modo tributario detallado si aplica).
        </p>
      </header>

      {parameters && (
        <GlobalPricingCard
          directSaleCommissionPct={param('direct_sale_commission_pct')}
          unifiedRegimePct={param('unified_regime_pct')}
        />
      )}

      <Card>
        <CardHeader>
          <CardTitle>{countLabel(channels.length, LIST_NOUNS.channels)}</CardTitle>
          <CardDescription>Activos e inactivos.</CardDescription>
        </CardHeader>
        <CardContent>
          <ChannelsManager initial={channels} />
        </CardContent>
      </Card>
    </div>
  );
}
