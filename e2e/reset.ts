import pg from 'pg';

const url = process.env.DATABASE_URL!;
if (!/test/.test(new URL(url).pathname)) throw new Error('Refusing to reset a database without "test" in its name');
const client = new pg.Client({ connectionString: url });
await client.connect();
await client.query('drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public');
await client.end();
