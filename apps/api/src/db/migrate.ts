import { existsSync } from 'node:fs';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { loadConfig } from '../config';

export async function runMigrations(connectionString: string): Promise<void> {
  const folder = [new URL('../../drizzle', import.meta.url), new URL('../drizzle', import.meta.url)].find((url) =>
    existsSync(url),
  );
  if (!folder) throw new Error('Migrations folder not found');
  const pool = new pg.Pool({ connectionString, max: 1 });
  try {
    await migrate(drizzle(pool), { migrationsFolder: folder.pathname });
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && /migrate\.(ts|js)$/.test(process.argv[1])) {
  await runMigrations(loadConfig().DATABASE_URL);
  console.warn('Migrations are up to date');
}
