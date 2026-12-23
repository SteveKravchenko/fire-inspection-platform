import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { CONFIG, type Config } from '../config';
import * as schema from './schema';

type Database = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/**
 * The only way to the database. There is no unscoped query method: work runs either for one company or, for sign-in,
 * webhooks and scheduled jobs, as the system. Row-level security enforces the choice inside PostgreSQL.
 */
@Injectable()
export class Db implements OnApplicationShutdown {
  readonly pool: pg.Pool;
  private readonly db: Database;

  constructor(@Inject(CONFIG) config: Config) {
    this.pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 20 });
    this.pool.on('error', () => undefined);
    this.db = drizzle(this.pool, { schema });
  }

  /**
   * `later`: do not wait for the disk at commit. Only for work that is followed by a normal commit before anyone is told
   * that it is saved, because that one also writes everything before it.
   */
  tenant<T>(
    companyId: string,
    work: (tx: Tx) => Promise<T>,
    options?: { snapshot?: boolean; later?: boolean },
  ): Promise<T> {
    return this.db.transaction(
      async (tx) => {
        const later = options?.later ? sql`, set_config('synchronous_commit', 'off', true)` : sql``;
        await tx.execute(sql`select set_config('app.company_id', ${companyId}, true)${later}`);
        return work(tx);
      },
      options?.snapshot ? { isolationLevel: 'repeatable read' } : undefined,
    );
  }

  system<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.system', 'on', true)`);
      return work(tx);
    });
  }

  private known: Promise<string> | undefined;
  /** Names this very database. A restored backup is another one, on the same server too. */
  origin(): Promise<string> {
    const ask = async (server: string) =>
      (
        await this.pool.query<{ origin: string }>(
          `select left(md5(${server} || oid::text), 8) as origin from pg_database where datname = current_database()`,
        )
      ).rows[0]!.origin;
    // Some hosted databases do not let an application read the first one.
    this.known ??= ask('(select system_identifier::text from pg_control_system())')
      .catch(() => ask(`''`))
      .catch((error: unknown) => {
        this.known = undefined;
        throw error;
      });
    return this.known;
  }

  /** Row-level security does not apply to superusers, so refuse to run as one. */
  async assertIsolated(): Promise<void> {
    const { rows } = await this.pool.query<{ unsafe: boolean }>(
      'select rolsuper or rolbypassrls as unsafe from pg_roles where rolname = current_user',
    );
    if (rows[0]?.unsafe)
      throw new Error('DATABASE_URL uses a role that bypasses row-level security. Use a plain role.');
  }

  async onApplicationShutdown() {
    await this.pool.end();
  }
}

/** The first row, for queries that always return one. */
export function one<T>(rows: T[]): T {
  const row = rows[0];
  if (row === undefined) throw new Error('Expected a row');
  return row;
}

export const isUniqueViolation = (error: unknown, constraint?: string): boolean => {
  const cause =
    (error as { cause?: { code?: string; constraint?: string } }).cause ??
    (error as { code?: string; constraint?: string });
  return cause?.code === '23505' && (!constraint || cause.constraint === constraint);
};
