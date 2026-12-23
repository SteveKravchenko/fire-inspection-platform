import type { Metadata } from 'next';
import { VisitDetail } from '@/components/app/visits';

export const metadata: Metadata = { title: 'Visit' };
export default async function Page({ params }: PageProps<'/app/visits/[id]'>) {
  return <VisitDetail id={(await params).id} />;
}
