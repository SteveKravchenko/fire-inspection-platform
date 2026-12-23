import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { connection } from 'next/server';
import { APP_NAME } from '@fip/core';
import { Providers } from '@/components/providers';
import './globals.css';

export const metadata: Metadata = {
  title: { default: `${APP_NAME}: fire extinguisher inspections`, template: `%s · ${APP_NAME}` },
  description:
    'Scan, inspect and report on fire extinguishers, with or without signal. For small fire-protection companies.',
};
export const viewport: Viewport = { themeColor: '#15181b' };

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Every page gets its own script nonce, so none can be prerendered.
  await connection();
  return (
    <html lang="en">
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
