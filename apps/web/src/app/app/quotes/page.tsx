import type { Metadata } from 'next';
import { Suspense } from 'react';
import { Quotes } from '@/components/app/quotes';

export const metadata: Metadata = { title: 'Quotes' };
export default function Page() {
  return (
    <Suspense>
      <Quotes />
    </Suspense>
  );
}
