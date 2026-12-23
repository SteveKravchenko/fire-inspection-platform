import type { ReactNode } from 'react';
import { Footer } from './public';
import { Logo } from './shell';

export const Legal = ({ title, children }: { title: string; children: ReactNode }) => (
  <div className="mx-auto flex min-h-dvh max-w-3xl flex-col px-4 py-10">
    <Logo />
    <main className="prose-page bg-paper border-line mt-8 rounded-md border p-6 sm:p-10">
      <h1>{title}</h1>
      <p className="bg-tag-wash rounded-md px-4 py-3">
        <b>Draft.</b> This text describes how the software works. A lawyer must review it before the first paying
        customer.
      </p>
      {children}
    </main>
    <Footer />
  </div>
);
