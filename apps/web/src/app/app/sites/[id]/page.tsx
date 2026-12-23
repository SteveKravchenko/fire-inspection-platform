import type { Metadata } from 'next';
import { SiteDetail } from '@/components/app/customers';

export const metadata: Metadata = { title: 'Site' };
export default async function Page({ params }: PageProps<'/app/sites/[id]'>) {
  return <SiteDetail id={(await params).id} />;
}
