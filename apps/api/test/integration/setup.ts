import pg from 'pg';
import { runMigrations } from '../../src/db/migrate';

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://fip_app:fip_app@127.0.0.1:5432/fip_test';

/** Starts from an empty schema, so the tests also prove that the migrations work from nothing. */
export default async function setup() {
  if (!/test/.test(new URL(TEST_DATABASE_URL).pathname))
    throw new Error('Refusing to reset a database without "test" in its name');
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  await client.query(
    'drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public',
  );
  await client.end();
  await runMigrations(TEST_DATABASE_URL);
}
