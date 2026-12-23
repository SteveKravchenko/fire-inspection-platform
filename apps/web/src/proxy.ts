import { NextResponse, type NextRequest } from 'next/server';

const API = process.env.API_ORIGIN ?? 'http://127.0.0.1:4000';
/** Where photos and logos are stored, when that is not this site itself: the address of the S3 bucket. */
const FILES = process.env.FILES_ORIGIN ?? '';
const DEV = process.env.NODE_ENV === 'development';

/**
 * Sends API calls to the API server and gives every page a strict content security policy. The browser only ever talks
 * to this origin, so the session cookies are first-party and need no CORS.
 */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (pathname.startsWith('/api/')) return NextResponse.rewrite(new URL(pathname + search, API));
  const nonce = btoa(crypto.randomUUID());
  const policy = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${DEV ? " 'unsafe-eval'" : ''}`,
    `style-src 'self' ${DEV ? "'unsafe-inline'" : `'nonce-${nonce}'`}`,
    "style-src-attr 'unsafe-inline'",
    `img-src 'self' blob: data: ${FILES}`,
    `connect-src 'self' ${FILES}`,
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
  const headers = new Headers(request.headers);
  headers.set('Content-Security-Policy', policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('Content-Security-Policy', policy);
  response.headers.set('X-Content-Type-Options', 'nosniff');
  // Sign-in and quote links carry their token after the #, which is never sent. This covers the rest of the address.
  response.headers.set('Referrer-Policy', 'same-origin');
  response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  return response;
}

export const config = { matcher: ['/((?!_next/static|_next/image|icon.svg).*)'] };
