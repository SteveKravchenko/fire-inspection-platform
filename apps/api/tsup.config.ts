import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { main: 'src/main.ts', migrate: 'src/db/migrate.ts', seed: 'src/db/seed.ts', jobs: 'src/jobs/cli.ts' },
  format: 'esm',
  target: 'node24',
  clean: true,
  splitting: true,
  noExternal: ['@fip/core'],
});
