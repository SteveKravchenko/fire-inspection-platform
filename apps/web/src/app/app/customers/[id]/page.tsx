import type { Metadata } from 'next';
import { CustomerDetail } from '@/components/app/customers';

export const metadata: Metadata = { title: 'Customer' };
export default async function Page({ params }: PageProps<'/app/customers/[id]'>) {
  return <CustomerDetail id={(await params).id} />;
}
