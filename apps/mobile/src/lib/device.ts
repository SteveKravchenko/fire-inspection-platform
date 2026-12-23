import { exclusive, type Database, type Value } from '@fip/sync-client';
import { getRandomBytes } from 'expo-crypto';
import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';
import { openDatabaseAsync, type SQLiteDatabase } from 'expo-sqlite';

/** Readable while the phone is locked, so a sync that is running can finish, but never copied to another phone. */
const options = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
export const secrets = {
  get: (key: string) => SecureStore.getItemAsync(key, options),
  set: (key: string, value: string) => SecureStore.setItemAsync(key, value, options),
  remove: (key: string) => SecureStore.deleteItemAsync(key, options),
};

const wrap = (db: SQLiteDatabase): Database =>
  exclusive({
    run: async (sql, ...params) => void (await db.runAsync(sql, params)),
    all: <T>(sql: string, ...params: Value[]) => db.getAllAsync<T>(sql, params),
    exec: (sql) => db.execAsync(sql),
    close: () => db.closeAsync(),
  });

/** Each technician has a database of their own on the phone, encrypted with a key that only this phone holds. */
export async function openStorage(userId: string): Promise<Database> {
  const name = `database-key-${userId}`;
  let key = await secrets.get(name);
  if (!key) {
    key = Array.from(getRandomBytes(32), (byte) => byte.toString(16).padStart(2, '0')).join('');
    await secrets.set(name, key);
  }
  const db = await openDatabaseAsync(`${userId}.db`);
  await db.execAsync(`PRAGMA key = "x'${key}'"; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;`);
  // A build without SQLCipher ignores the key without a word. Expo Go is one, so only real builds insist on it.
  const [cipher] = await db.getAllAsync<{ cipher_version?: string }>('PRAGMA cipher_version');
  if (!__DEV__ && !cipher?.cipher_version) throw new Error('This build cannot encrypt its database');
  return wrap(db);
}

/** Asks for the face, the finger or the phone's code. A phone without any of them has no lock to use. */
export async function unlock(): Promise<boolean> {
  if ((await LocalAuthentication.getEnrolledLevelAsync()) === LocalAuthentication.SecurityLevel.NONE) return true;
  return (await LocalAuthentication.authenticateAsync({ promptMessage: 'Unlock TagRound' })).success;
}
