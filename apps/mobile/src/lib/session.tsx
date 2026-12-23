import {
  createContext,
  use,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { LocalStore, SyncEngine, type Draft, type NewFile } from '@fip/sync-client';
import { randomUUID } from 'expo-crypto';
import { addNetworkStateListener } from 'expo-network';
import { AppState } from 'react-native';
import { ApiClient, type TokenPair } from './api';
import { openStorage, secrets } from './device';

/** With work waiting, a sync is tried every minute. Otherwise every 15 minutes, to hear about changes to the route. */
const RETRY = 60_000;
const REFRESH = 15 * 60_000;

interface Saved {
  userId: string;
  refreshToken: string;
}
export interface Work {
  userId: string;
  api: ApiClient;
  store: LocalStore;
  engine: SyncEngine;
}
interface Session {
  loading: boolean;
  work: Work | null;
  signIn(tokens: TokenPair): Promise<void>;
  signOut(): Promise<void>;
}
const SessionContext = createContext<Session | null>(null);
export const newId = randomUUID;

async function open(saved: Saved): Promise<Work> {
  const store = await LocalStore.open(await openStorage(saved.userId), { now: () => new Date(), newId });
  const api = new ApiClient(saved.refreshToken, (refreshToken) =>
    secrets.set('session', JSON.stringify({ userId: saved.userId, refreshToken } satisfies Saved)),
  );
  return { userId: saved.userId, api, store, engine: new SyncEngine(store, api) };
}
const userOf = (accessToken: string): string => {
  const [, claims = ''] = accessToken.split('.');
  return (JSON.parse(atob(claims.replaceAll('-', '+').replaceAll('_', '/'))) as { sub: string }).sub;
};

export function SessionProvider({ children }: { children: ReactNode }) {
  const [work, setWork] = useState<Work | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    secrets
      .get('session')
      .then((text) => (text ? open(JSON.parse(text) as Saved) : null))
      .then(setWork)
      .catch((error: unknown) => console.error('Could not open the saved session', error))
      .finally(() => setLoading(false));
  }, []);

  const signIn = useCallback(
    async (tokens: TokenPair) => {
      const userId = userOf(tokens.accessToken);
      // Signing in again after the session ended keeps the open database and everything waiting in it.
      const next = work?.userId === userId ? work : await open({ userId, refreshToken: tokens.refreshToken });
      if (work && next !== work) await work.store.close();
      await next.api.use(tokens);
      setWork(next);
      void next.engine.sync();
    },
    [work],
  );
  const signOut = useCallback(async () => {
    if (!work) return;
    await secrets.remove('session');
    setWork(null);
    await work.api.logout();
    await work.store.forgetRecords();
    await work.store.close();
  }, [work]);

  useEffect(() => {
    if (!work) return;
    const { engine, store } = work;
    let last = 0;
    const sync = () => {
      last = Date.now();
      void engine.sync();
    };
    sync();
    const network = addNetworkStateListener((state) => state.isInternetReachable !== false && sync());
    const app = AppState.addEventListener('change', (state) => state === 'active' && sync());
    const timer = setInterval(async () => {
      const { waiting, files } = await store.summary();
      if (waiting + files > 0 || Date.now() - last >= REFRESH) sync();
    }, RETRY);
    return () => {
      network.remove();
      app.remove();
      clearInterval(timer);
    };
  }, [work]);

  return <SessionContext value={{ loading, work, signIn, signOut }}>{children}</SessionContext>;
}

export function useSession(): Session {
  const session = use(SessionContext);
  if (!session) throw new Error('SessionProvider is missing');
  return session;
}
export function useWork(): Work {
  const { work } = useSession();
  if (!work) throw new Error('Nobody is signed in');
  return work;
}
export const useSyncState = () => {
  const { engine } = useWork();
  return useSyncExternalStore(engine.subscribe, () => engine.state);
};
/** Saves work on the phone first, then tries to send it. */
export function useRecord() {
  const { store, engine } = useWork();
  return async (operations: Draft[], files?: NewFile[]) => {
    await store.record(operations, files);
    void engine.sync();
  };
}
/** Reads from the phone's database, and again after every change to it. `key` names what is read. */
export function useLive<T>(key: string, load: (store: LocalStore) => Promise<T>): T | undefined {
  const { store } = useWork();
  const [result, setResult] = useState<{ key: string; value: T }>();
  const latest = useRef(load);
  useEffect(() => {
    latest.current = load;
  });
  useEffect(() => {
    let turn = 0;
    const run = () => {
      const mine = ++turn;
      latest.current(store).then(
        (value) => mine === turn && setResult({ key, value }),
        (error: unknown) => mine === turn && console.error(`Reading ${key} failed`, error),
      );
    };
    run();
    const stop = store.subscribe(run);
    return () => {
      turn = Infinity;
      stop();
    };
  }, [store, key]);
  return result?.key === key ? result.value : undefined;
}
