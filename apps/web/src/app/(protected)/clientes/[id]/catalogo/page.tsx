import { notFound } from 'next/navigation';
import { api, ApiError } from '@/lib/api-server';
import { hasPermission, requirePermission } from '@/lib/auth';
import { CatalogView, type Catalog } from './catalog-view';

export default async function CustomerCatalogPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePermission('customer:read');
  // El markup y la ganancia piden "Ver costos y márgenes" (F25·2): sin él, la
  // API no los manda y rechaza el PDF interno.
  const canSeeMargins = hasPermission(user, 'pricing:margins:read');
  const { id } = await params;

  let catalog: Catalog;
  try {
    catalog = await api<Catalog>(`/customers/${id}/catalog`);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) notFound();
    throw err;
  }

  return <CatalogView catalog={catalog} canSeeMargins={canSeeMargins} />;
}
