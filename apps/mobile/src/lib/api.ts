import type { Reply, Transport } from '@fip/sync-client';
import { API_URL } from './config';

const TIMEOUT = 60_000;
async function send(method: string, path: string, body: unknown, token?: string | null): Promise<Reply> {
  const response = await fetch(`${API_URL}/api/v1${path}`, {
    method,
    headers: {
      'x-client': 'mobile',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'omit',
    signal: AbortSignal.timeout(TIMEOUT),
  });
  const text = await response.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    // A page from a hotel or guest network login is not an answer from the server.
    if (response.ok) throw new TypeError('Not an answer from the server');
  }
  return { status: response.status, body: parsed };
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
export const messageOf = (error: unknown) =>
  error instanceof ApiError ? error.message : 'No connection to the server. Check your signal and try again.';

/** Calls made before anyone is signed in. */
export async function call<T>(path: string, body: unknown): Promise<T> {
  return unwrap<T>(await send('POST', path, body));
}
function unwrap<T>(reply: Reply): T {
  if (reply.status < 300) return reply.body as T;
  const message = (reply.body as { title?: string } | null)?.title;
  throw new ApiError(reply.status, message ?? 'The server could not do this. Try again later.');
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
}
/** Adds the token to each call and renews it when it has run out. */
export class ApiClient implements Transport {
  private access: string | null = null;
  private renewing: Promise<boolean> | null = null;
  constructor(
    private refreshToken: string,
    private readonly save: (refreshToken: string) => Promise<void>,
  ) {}
  use(tokens: TokenPair) {
    this.access = tokens.accessToken;
    this.refreshToken = tokens.refreshToken;
    return this.save(tokens.refreshToken);
  }
  private renew(): Promise<boolean> {
    this.renewing ??= send('POST', '/auth/refresh', { refreshToken: this.refreshToken })
      .then(async (reply) => {
        if (reply.status === 401) return false;
        await this.use(unwrap<TokenPair>(reply));
        return true;
      })
      .finally(() => (this.renewing = null));
    return this.renewing;
  }
  async request(method: 'GET' | 'POST', path: string, body?: unknown): Promise<Reply> {
    if (this.access) {
      const reply = await send(method, path, body, this.access);
      if (reply.status !== 401) return reply;
    }
    if (!(await this.renew())) return { status: 401, body: null };
    return send(method, path, body, this.access);
  }
  async post<T>(path: string, body?: unknown): Promise<T> {
    return unwrap<T>(await this.request('POST', path, body));
  }
  async upload(url: string, headers: Record<string, string>, bytes: Uint8Array) {
    const response = await fetch(url, {
      method: 'PUT',
      headers,
      body: bytes as unknown as BodyInit,
      credentials: 'omit',
      signal: AbortSignal.timeout(120_000),
    });
    return { ok: response.ok, status: response.status };
  }
  logout = () => send('POST', '/auth/logout', { refreshToken: this.refreshToken }).catch(() => undefined);
}
