import { exclusive, type Database, type Value } from '@fip/sync-client';
import { openDatabaseAsync } from 'expo-sqlite';

/** The browser build is for tests and demos. It has no Keychain and no encryption, so it is not for real customers. */
export const secrets = {
  get: async (key: string) => localStorage.getItem(key),
  set: async (key: string, value: string) => localStorage.setItem(key, value),
  remove: async (key: string) => localStorage.removeItem(key),
};
export async function openStorage(userId: string): Promise<Database> {
  const db = await openDatabaseAsync(`${userId}.db`);
  return exclusive({
    run: async (sql, ...params) => void (await db.runAsync(sql, params)),
    all: <T>(sql: string, ...params: Value[]) => db.getAllAsync<T>(sql, params),
    exec: (sql) => db.execAsync(sql),
    close: () => db.closeAsync(),
  });
}
export const unlock = async () => true;
