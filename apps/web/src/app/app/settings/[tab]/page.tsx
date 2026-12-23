import type { Metadata } from 'next';
import { Suspense } from 'react';
import { Settings } from '@/components/app/company';

export const metadata: Metadata = { title: 'Settings' };
export default async function Page({ params }: PageProps<'/app/settings/[tab]'>) {
  const { tab } = await params;
  return (
    <Suspense>
      <Settings tab={tab} />
    </Suspense>
  );
}
