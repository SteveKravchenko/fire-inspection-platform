import type { Metadata } from 'next';
import { Suspense } from 'react';
import { Units } from '@/components/app/units';

export const metadata: Metadata = { title: 'Extinguishers' };
export default function Page() {
  return (
    <Suspense>
      <Units />
    </Suspense>
  );
}
