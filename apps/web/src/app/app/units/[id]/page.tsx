import type { Metadata } from 'next';
import { UnitDetail } from '@/components/app/units';

export const metadata: Metadata = { title: 'Extinguisher' };
export default async function Page({ params }: PageProps<'/app/units/[id]'>) {
  return <UnitDetail id={(await params).id} />;
}
