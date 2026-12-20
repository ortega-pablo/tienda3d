import { api } from '@/lib/api-server';
import { requirePermission } from '@/lib/auth';
import { CustomersList } from './customers-list';
import type { CustomerListItem } from './types';

export default async function CustomersPage() {
  const user = await requirePermission('customer:read');
  const customers = await api<CustomerListItem[]>('/customers');
  const canWrite = user.permissions.includes('customer:write');
  // "Correr el cierre mensual" (F26·6, D33): de entrada, solo el admin.
  const canRunMonthlyClose = user.permissions.includes('customer:monthly-close');

  return (
    <CustomersList
      customers={customers}
      canWrite={canWrite}
      canRunMonthlyClose={canRunMonthlyClose}
    />
  );
}
