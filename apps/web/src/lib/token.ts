'use client';
import { useEffect, useState } from 'react';

/**
 * The token of an emailed link. It travels after the #, which browsers never send to a server or in a Referer header.
 * undefined while the page is still loading, null when the link has none.
 */
export function useLinkToken(): string | null | undefined {
  const [token, setToken] = useState<string | null>();
  useEffect(() => setToken(location.hash.slice(1) || null), []);
  return token;
}
