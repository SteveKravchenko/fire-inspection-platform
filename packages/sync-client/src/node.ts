import { DatabaseSync } from 'node:sqlite';
import { exclusive, type Database, type Value } from './sql';

/** For tests. The app uses expo-sqlite. */
export function openNodeDatabase(path = ':memory:'): Database {
  const db = new DatabaseSync(path);
  return exclusive({
    run: async (sql, ...params) => void db.prepare(sql).run(...params),
    all: async <T>(sql: string, ...params: Value[]) => db.prepare(sql).all(...params) as T[],
    exec: async (sql) => db.exec(sql),
    close: async () => db.close(),
  });
}
