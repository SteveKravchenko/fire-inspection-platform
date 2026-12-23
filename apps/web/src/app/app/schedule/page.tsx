import type { Metadata } from 'next';
import { Suspense } from 'react';
import { Schedule } from '@/components/app/schedule';

export const metadata: Metadata = { title: 'Schedule' };
export default function Page() {
  return (
    <Suspense>
      <Schedule />
    </Suspense>
  );
}
