import type { Metadata } from 'next';
import { PortalQuotePage } from '@/components/portal';

export const metadata: Metadata = { title: 'Quote' };
export default async function Page({ params }: PageProps<'/portal/quotes/[id]'>) {
  return <PortalQuotePage id={(await params).id} />;
}
