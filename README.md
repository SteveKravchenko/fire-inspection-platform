# Fire Inspection Platform

Offline-first software for small fire-protection companies. Technicians scan each extinguisher and record the inspection
on their phone, even without signal. The office sends compliance reports, and quotes for anything that failed.

See [docs/SCOPE.md](docs/SCOPE.md) for what version 1.0 covers and what it leaves for later.

| Folder                 | What it is                                                                                         |
| ---------------------- | -------------------------------------------------------------------------------------------------- |
| `packages/core`        | Rules, due dates, permissions and every input and sync type. The server and the apps share it.     |
| `packages/sync-client` | The phone's encrypted store and sync engine, without any phone code, so tests can run many phones. |
| `apps/api`             | NestJS API and background worker: PostgreSQL with row-level security, Redis queues, PDFs, email.   |
| `apps/web`             | Next.js: public site, office app under `/app`, customer portal under `/portal`.                    |
| `apps/mobile`          | Expo app for technicians, iOS and Android. It also runs in a browser, for tests and previews.      |
| `e2e`                  | Browser tests that run the built API, web app and technician app together.                         |

## Run it on your computer

You need Node 24 or newer, pnpm 12 and Docker.

```bash
docker compose up -d
cp .env.example .env
pnpm install
pnpm --filter @fip/api exec playwright-core install chromium
pnpm --filter @fip/api db:migrate
pnpm --filter @fip/api db:seed
pnpm dev
```

Open http://localhost:3000. Emails arrive at http://localhost:8025. Every demo account has the password
`demo-password-123`:

| Account                                     | Use                                                                         |
| ------------------------------------------- | --------------------------------------------------------------------------- |
| `owner@demo.example`, `office@demo.example` | Office app. Authenticator key: `JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP`           |
| `tech@demo.example`, `tech2@demo.example`   | Technicians                                                                 |
| `manager@demo.example`                      | Customer portal at `/portal`. The sign-in link comes by email, no password. |

### The technician app

```bash
pnpm --filter @fip/mobile start   # then press w for the browser preview
```

On a phone, `localhost` is the phone itself, so give the app your computer's address in the same Wi-Fi:

```bash
EXPO_PUBLIC_API_URL=http://192.168.1.20:3000 pnpm --filter @fip/mobile start
```

The local database is encrypted only in a real build (`eas build`), not in Expo Go or the browser preview. A production
build refuses to start without the encryption.

## Checks

```bash
pnpm lint && pnpm format:check && pnpm typecheck && pnpm test
pnpm test:integration   # needs docker compose; resets the database fip_test
EXPO_PUBLIC_API_URL=http://localhost:4100 pnpm build
pnpm e2e                # the same, with real browsers
pnpm --filter @fip/api load 500     # 500 phones sync at the same moment
```
