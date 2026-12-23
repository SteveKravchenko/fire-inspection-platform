# Fire Inspection Platform

Offline-first software for small fire-protection companies. Technicians scan each extinguisher and record the inspection
on their phone, even without signal. The office sends compliance reports, and quotes for anything that failed.

Version 1.0 covers one workflow from end to end:

> scan a tag → inspect offline → sync → report to the building → quote for what failed → approval in the portal → work order

## The technician app

<table>
  <tr>
    <td width="25%" valign="top">
      <img src="docs/images/phone/route.png" alt="The visits of today and tomorrow, each with its address and the number of units due" />
      <br /><b>Route.</b> The day in order, with what is due at each stop.
    </td>
    <td width="25%" valign="top">
      <img src="docs/images/phone/site.png" alt="A site with access notes, a note from the office and the units still to do" />
      <br /><b>Site.</b> Notes from the office and what is still to do.
    </td>
    <td width="25%" valign="top">
      <img src="docs/images/phone/scan.png" alt="The camera reads the QR code on an extinguisher and offers All passed or Something failed" />
      <br /><b>Scan.</b> Tap All passed and scan the next one.
    </td>
    <td width="25%" valign="top">
      <img src="docs/images/phone/unit.png" alt="One extinguisher: where it hangs, what it is, and when each service is due" />
      <br /><b>Unit.</b> Due dates for every service, from your own rules.
    </td>
  </tr>
  <tr>
    <td width="25%" valign="top">
      <img src="docs/images/phone/checklist.png" alt="A checklist where one point is marked as failed and the others as passed" />
      <br /><b>Checklist.</b> Tap only what fails.
    </td>
    <td width="25%" valign="top">
      <img src="docs/images/phone/deficiency.png" alt="A form with what is wrong, how serious it is, and a note" />
      <br /><b>Deficiency.</b> What is wrong and how serious, with photos.
    </td>
    <td width="25%" valign="top">
      <img src="docs/images/phone/signature.png" alt="The summary of the visit and the signature of the technician" />
      <br /><b>Signature.</b> Technician and customer sign on the phone.
    </td>
    <td width="25%" valign="top">
      <img src="docs/images/phone/offline.png" alt="No connection, and three records wait on the phone to be sent" />
      <br /><b>No signal.</b> Work waits on the phone and is sent exactly once.
    </td>
  </tr>
</table>

The pictures show the browser version of the app with the demo data. The camera picture is simulated.

## What it does

- **Technicians** see their route, check in, scan units, record inspections and deficiencies, add or swap units and collect
  signatures. All of it works in a basement without signal.
- **The office** keeps customers, sites and equipment, imports them from a CSV file, prints QR labels, plans visits, sends
  quotes and sees what is overdue. A report goes out by itself when a technician submits a visit.
- **Customers** open the portal with a link from their email, without a password. They download reports, approve a quote line by
  line and ask for service.

Finished inspections cannot be changed or deleted. A correction is added next to the original.

## Documents

- [docs/SCOPE.md](docs/SCOPE.md): what version 1.0 covers and what it leaves for later
- [docs/OPERATIONS.md](docs/OPERATIONS.md): run it on a server, update it, back it up
- [docs/LAUNCH.md](docs/LAUNCH.md): what is left to do before the first customer
- [CHANGELOG.md](CHANGELOG.md): what changed

## How it is built

| Part           | Built with                                                                               |
| -------------- | ---------------------------------------------------------------------------------------- |
| Technician app | Expo 58, React Native 0.88, SQLite with SQLCipher                                        |
| Web app        | Next.js 16, React 19, Tailwind CSS 4, TanStack Query 5                                   |
| API and worker | Node 26, NestJS 12, Drizzle ORM, PostgreSQL 18, Redis 8 with BullMQ 6, Chromium for PDFs |
| Shared         | TypeScript 6, Zod 4, pnpm and Turborepo                                                  |
| Tests          | Vitest, fast-check, Playwright, axe                                                      |

| Folder                 | What it is                                                                                       |
| ---------------------- | ------------------------------------------------------------------------------------------------ |
| `packages/core`        | Rules, due dates, permissions and every input and sync type. The server and the apps share it.   |
| `packages/sync-client` | The phone's store and sync engine, without any phone code, so tests can run many phones.         |
| `apps/api`             | NestJS API and background worker: PostgreSQL with row-level security, Redis queues, PDFs, email. |
| `apps/web`             | Next.js: public site, office app under `/app`, customer portal under `/portal`.                  |
| `apps/mobile`          | Expo app for technicians, iOS and Android. It also runs in a browser, for tests and previews.    |
| `infra/production`     | Containers, HTTPS and backups for one server.                                                    |
| `e2e`                  | Browser tests that run the built API, web app and technician app together.                       |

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

### Start the technician app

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
