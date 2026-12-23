import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/**'],
      thresholds: {
        'src/rules.ts': { lines: 90, branches: 90 },
        'src/unit-status.ts': { lines: 90 },
        'src/quotes.ts': { lines: 90 },
      },
    },
  },
});
