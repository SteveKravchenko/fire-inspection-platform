'use client';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields: { field: string; message: string }[] = [],
  ) {
    super(message);
  }
}
interface Options {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** Repeating a request with the same key returns the first answer instead of doing the work twice. */
  idempotencyKey?: string;
}

const csrf = () => /(?:^|; )fip_csrf=([^;]+)/.exec(document.cookie)?.[1] ?? '';
let refreshing: Promise<boolean> | null = null;
/** One refresh at a time, shared by every request that ran into the expired session. */
const refresh = () =>
  (refreshing ??= fetch('/api/v1/auth/refresh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf() },
    body: '{}',
  })
    .then((res) => res.ok)
    .catch(() => false)
    .finally(() => (refreshing = null)));

async function send(path: string, { method = 'GET', body, idempotencyKey }: Options): Promise<Response> {
  try {
    return await fetch(`/api/v1${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(method === 'GET' ? {} : { 'X-CSRF-Token': csrf() }),
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'offline', 'No connection to the server. Check your internet connection and try again.');
  }
}

async function request(path: string, options: Options): Promise<Response> {
  let res = await send(path, options);
  const isPortal = path.startsWith('/portal/');
  if (res.status === 401 && !isPortal && !path.startsWith('/auth/') && (await refresh()))
    res = await send(path, options);
  if (path === '/auth/me' && res.status === 401 && (await refresh())) res = await send(path, options);
  if (res.ok) return res;
  const problem = (await res.json().catch(() => ({}))) as {
    title?: string;
    code?: string;
    errors?: { field: string; message: string }[];
  };
  if (problem.code === 'unauthenticated' && !location.pathname.endsWith('/login'))
    location.assign(
      isPortal
        ? '/portal/login'
        : `/login?next=${encodeURIComponent(location.pathname.startsWith('/app') ? location.pathname + location.search : '/app')}`,
    );
  throw new ApiError(
    res.status,
    problem.code ?? 'unknown',
    problem.title ?? 'The server gave an unexpected answer. Try again in a moment.',
    problem.errors,
  );
}

export async function api<T = void>(path: string, options: Options = {}): Promise<T> {
  const res = await request(path, options);
  return (res.status === 204 || !res.headers.get('content-type')?.includes('json') ? undefined : await res.json()) as T;
}
export async function download(path: string, filename: string, options: Options = {}) {
  const url = URL.createObjectURL(await (await request(path, options)).blob());
  const link = Object.assign(document.createElement('a'), { href: url, download: filename });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** The address is the cache key, so two parts of a page that ask for the same thing share one request. */
export const useGet = <T>(path: string | null) =>
  useQuery({ queryKey: [path], queryFn: () => api<T>(path!), enabled: path !== null });

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}
export function usePages<T>(path: string) {
  const query = useInfiniteQuery({
    queryKey: [path, 'pages'],
    initialPageParam: '',
    queryFn: ({ pageParam }) =>
      api<Page<T>>(`${path}${path.includes('?') ? '&' : '?'}${pageParam ? `cursor=${pageParam}` : ''}`),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
  return { ...query, items: query.data?.pages.flatMap((page) => page.items) };
}

/** Runs a change, then refreshes whatever is on screen. */
export function useSend<Input = void, Result = unknown>(
  work: (input: Input) => Promise<Result>,
  onDone?: (result: Result, input: Input) => void,
) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: work,
    onSuccess: (result, input) => {
      onDone?.(result, input);
      void client.invalidateQueries();
    },
  });
}

export const query = (values: Record<string, string | number | null | undefined>) => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) if (value) params.set(key, String(value));
  return params.size ? `?${params}` : '';
};

/** Uploads a picture straight to storage through a signed link and returns its ID. */
export async function uploadImage(kind: 'logo', file: File): Promise<string> {
  const fileId = crypto.randomUUID();
  const target = await api<{ url: string; headers: Record<string, string> }>('/files/presign', {
    method: 'POST',
    body: { fileId, kind, contentType: file.type, sizeBytes: file.size },
  });
  const res = await fetch(target.url, { method: 'PUT', headers: target.headers, body: file });
  if (!res.ok) throw new ApiError(res.status, 'upload', 'The picture could not be uploaded. Try again.');
  await api(`/files/${fileId}/complete`, { method: 'POST' });
  return fileId;
}
