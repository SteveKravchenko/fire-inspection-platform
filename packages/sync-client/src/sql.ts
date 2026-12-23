/** The few database calls the store needs, so the same code runs on expo-sqlite in the app and on node:sqlite in tests. */
export type Value = string | number | null | Uint8Array;
export interface Sql {
  run(sql: string, ...params: Value[]): Promise<void>;
  all<T>(sql: string, ...params: Value[]): Promise<T[]>;
}
export interface Database extends Sql {
  /** Calls outside the transaction wait until it is over, so nothing slips in between its statements. */
  transaction<T>(work: (tx: Sql) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** Turns a plain connection into a Database by letting one user of the connection in at a time. */
export function exclusive(connection: Sql & { exec(sql: string): Promise<void>; close(): Promise<void> }): Database {
  let tail: Promise<unknown> = Promise.resolve();
  const next = <T>(work: () => Promise<T>): Promise<T> => {
    const result = tail.then(work);
    tail = result.catch(() => undefined);
    return result;
  };
  return {
    run: (sql, ...params) => next(() => connection.run(sql, ...params)),
    all: (sql, ...params) => next(() => connection.all(sql, ...params)),
    close: () => next(() => connection.close()),
    transaction: (work) =>
      next(async () => {
        await connection.exec('BEGIN IMMEDIATE');
        try {
          const result = await work(connection);
          await connection.exec('COMMIT');
          return result;
        } catch (error) {
          await connection.exec('ROLLBACK');
          throw error;
        }
      }),
  };
}

/** Each entry runs once, in order. Never edit one that has shipped: phones in the field hold work that was not sent. */
export const MIGRATIONS = [
  `CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
   CREATE TABLE record (
     kind TEXT NOT NULL, id TEXT NOT NULL, site_id TEXT, unit_id TEXT, tag TEXT, data TEXT NOT NULL,
     PRIMARY KEY (kind, id));
   CREATE INDEX record_site ON record (kind, site_id);
   CREATE INDEX record_unit ON record (kind, unit_id);
   CREATE INDEX record_tag ON record (kind, tag);
   CREATE TABLE operation (
     seq INTEGER PRIMARY KEY AUTOINCREMENT, op_id TEXT NOT NULL UNIQUE, type TEXT NOT NULL, device_time TEXT NOT NULL,
     payload TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'waiting', attempts INTEGER NOT NULL DEFAULT 0,
     code TEXT, reason TEXT);
   CREATE TABLE file (
     id TEXT PRIMARY KEY, kind TEXT NOT NULL, content_type TEXT NOT NULL, bytes BLOB NOT NULL,
     attempts INTEGER NOT NULL DEFAULT 0, reason TEXT, created_at TEXT NOT NULL);`,
];
export async function migrate(db: Database, migrations = MIGRATIONS): Promise<void> {
  const [row] = await db.all<{ user_version: number }>('PRAGMA user_version');
  for (let version = row?.user_version ?? 0; version < migrations.length; version++)
    await db.transaction(async (tx) => {
      for (const statement of migrations[version]!.split(';')) if (statement.trim()) await tx.run(statement);
      await tx.run(`PRAGMA user_version = ${version + 1}`);
    });
}
