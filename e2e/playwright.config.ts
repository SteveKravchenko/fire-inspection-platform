import { defineConfig, devices } from '@playwright/test';

/**
 * Runs the built API, web app and technician app on their own ports, against the test database and Mailpit from docker
 * compose. With E2E_URL it starts nothing and tests what already runs there, such as the production containers.
 */
const RUNNING = process.env.E2E_URL;
export const WEB = RUNNING ?? 'http://localhost:3100';
export const API = RUNNING ?? 'http://localhost:4100';
export const PHONE = 'http://localhost:8181';
export const DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://fip_app:fip_app@127.0.0.1:5432/fip_test';

export default defineConfig({
  testDir: 'tests',
  timeout: 90_000,
  expect: { timeout: 10_000 },
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: {
    baseURL: WEB,
    actionTimeout: 10_000,
    ...devices['Desktop Chrome'],
    trace: 'retain-on-failure',
    launchOptions: { executablePath: process.env.CHROMIUM_PATH || undefined },
  },
  webServer: RUNNING
    ? undefined
    : [
        {
          command:
            'node reset.ts && node ../apps/api/dist/migrate.js && node ../apps/api/dist/seed.js && node ../apps/api/dist/main.js',
          url: `${API}/api/v1/health`,
          timeout: 60_000,
          env: {
            PORT: '4100',
            DATABASE_URL,
            QUEUE_PREFIX: `e2e-${process.pid}`,
            STORAGE_DIR: 'test-results/files',
            WEB_URL: WEB,
            API_URL: WEB,
            CORS_ORIGINS: PHONE,
            RATE_LIMIT_PER_MINUTE: '100000',
            LOG_LEVEL: 'warn',
          },
        },
        {
          command: 'node ../apps/web/.next/standalone/apps/web/server.js',
          url: `${WEB}/login`,
          timeout: 60_000,
          env: { PORT: '3100', HOSTNAME: '127.0.0.1', API_ORIGIN: API },
        },
        { command: 'node serve-phone.ts', url: PHONE, timeout: 20_000, env: { PORT: '8181' } },
      ],
});
