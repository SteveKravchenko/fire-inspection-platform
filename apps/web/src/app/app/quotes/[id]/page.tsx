import type { Metadata } from 'next';
import { QuoteDetail } from '@/components/app/quotes';

export const metadata: Metadata = { title: 'Quote' };
export default async function Page({ params }: PageProps<'/app/quotes/[id]'>) {
  return <QuoteDetail id={(await params).id} />;
}
