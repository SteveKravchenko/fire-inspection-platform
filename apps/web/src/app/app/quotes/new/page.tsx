import type { Metadata } from 'next';
import { Suspense } from 'react';
import { NewQuote } from '@/components/app/quotes';

export const metadata: Metadata = { title: 'New quote' };
export default function Page() {
  return (
    <Suspense>
      <NewQuote />
    </Suspense>
  );
}
