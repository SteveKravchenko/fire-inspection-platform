import type { ReactNode } from 'react';
import { APP_NAME } from '@fip/core';
import { Logo } from './shell';
import { TextLink } from './ui';

/** One task on a page of its own: sign in, confirm an email, answer a quote. */
export function Focused({
  title,
  sub,
  children,
  wide,
}: {
  title: string;
  sub?: ReactNode;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <div className="mx-auto flex min-h-dvh w-full flex-col items-center px-4 py-10">
      <Logo />
      <main
        className={`bg-paper border-line mt-8 w-full rounded-md border p-6 sm:p-8 ${wide ? 'max-w-3xl' : 'max-w-md'}`}
      >
        <h1>{title}</h1>
        {sub && <div className="text-ink-2 mt-2">{sub}</div>}
        <div className="mt-6">{children}</div>
      </main>
      <Footer />
    </div>
  );
}
export const Footer = () => (
  <footer className="text-ink-2 mt-auto flex flex-wrap justify-center gap-x-5 gap-y-1 pt-10 text-[13px]">
    <span>{APP_NAME}</span>
    <TextLink href="/terms">Terms</TextLink>
    <TextLink href="/privacy">Privacy</TextLink>
    <TextLink href="/portal/login">For building managers</TextLink>
  </footer>
);
