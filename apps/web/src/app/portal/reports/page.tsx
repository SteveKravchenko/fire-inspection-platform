import type { Metadata } from 'next';
import { PortalReports } from '@/components/portal';

export const metadata: Metadata = { title: 'Inspection reports' };
export default async function Page({ searchParams }: PageProps<'/portal/reports'>) {
  const { site } = await searchParams;
  return <PortalReports siteId={typeof site === 'string' ? site : undefined} />;
}
