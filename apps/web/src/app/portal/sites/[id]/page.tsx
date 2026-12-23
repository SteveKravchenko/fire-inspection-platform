import type { Metadata } from 'next';
import { PortalSite } from '@/components/portal';

export const metadata: Metadata = { title: 'Site' };
export default async function Page({ params }: PageProps<'/portal/sites/[id]'>) {
  return <PortalSite id={(await params).id} />;
}
