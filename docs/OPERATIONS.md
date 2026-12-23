# Running it in production

Everything runs on one server with Docker Compose: Caddy (HTTPS), the web app, the API, the worker, PostgreSQL and Redis.
Moving parts out later needs only other addresses in `.env`, no change to the code.

## What you need

- A Linux server with 2 CPU cores and 4 GB of memory, and Docker with the Compose plugin. Ports 80 and 443 are open.
- A domain name that points to the server.
- An email provider with SMTP. Set up SPF, DKIM and DMARC for the sending domain, or reports land in spam.

## First start

```bash
git clone https://github.com/SteveKravchenko/fire-inspection-platform.git && cd fire-inspection-platform/infra/production
cp .env.example .env && chmod 600 .env
```

Fill in `.env`. Make each of the four secrets with `openssl rand -hex 32`. Keep a copy of `ENCRYPTION_KEY` in your password
manager: with a restored database but without this key, nobody can use their authenticator app any more.

```bash
docker compose up -d --build --wait
```

Caddy gets the certificate by itself. Open `https://your-domain/signup` and create the first company.

## Update

```bash
./backup.sh
git pull
docker compose up -d --build --wait
```

The `migrate` container brings the database up to date before the new API starts. Requests fail for a few seconds during
the switch. Phones keep their work and send it again, so nobody loses anything.

To go back, check out the version before and run the same command. If the newer version changed the database in a way the
older one cannot use, restore the backup as well.

Rebuild once a month even without an update, for the security fixes of the base images:

```bash
docker compose build --pull --no-cache && docker compose up -d --wait
```

## Backups

`./backup.sh` saves the database and the stored files into `infra/production/backups` and removes backups older than 30
days. Run it from cron, and copy the folder to another place right after:

```
15 * * * * /srv/fire-inspection-platform/infra/production/backup.sh /srv/backups && rclone copy /srv/backups remote:fip
```

What was entered after the last backup is lost when the server is lost. The requirements allow 5 minutes. To get there, use
a hosted PostgreSQL with point-in-time recovery and set `DATABASE_URL` in `.env`. The app's role must not be a superuser
and must not have `BYPASSRLS`. The API refuses to start otherwise.

### Restore

Practise this every three months, on another server. `NAME` is the start of the two file names. This **replaces** the
database.

```bash
docker compose stop api worker web
docker compose up -d --wait postgres
docker compose exec -T postgres sh -c 'dropdb -U postgres --force fip && createdb -U postgres -O fip_app fip'
docker compose exec -T postgres pg_restore -U postgres -d fip --exit-on-error < backups/NAME.dump
docker compose run --rm -T --no-deps api tar -C /data/files -xzf - < backups/NAME.files.tgz
docker compose up -d --build --wait
```

Always restore into a newly created database, as above. The phones then notice that it is another one and download
everything again. Work that a phone has not sent yet stays on the phone and is sent afterwards.

## Monitoring

Let an uptime monitor call these every minute. Both answer 200 when all is well and 503 when not:

| Address               | Reports                                                                           |
| --------------------- | --------------------------------------------------------------------------------- |
| `/api/v1/health`      | The API, the database and Redis.                                                  |
| `/api/v1/health/jobs` | A stopped worker, or a report, email or Stripe event that failed after 6 retries. |

Look at the failed jobs, and start them again after the cause is gone:

```bash
docker compose exec worker node dist/jobs.js
docker compose exec worker node dist/jobs.js retry
```

Logs are JSON, one line per request or job, without passwords, tokens or the values of queries. An error on the screen
shows its request ID, which finds the line:

```bash
docker compose logs api | grep REQUEST_ID
```

## Files in a bucket

Set `STORAGE=s3`, the `S3_*` values, the keys and `FILES_ORIGIN`. The bucket stays private. Its CORS rules must allow
`PUT` and `GET` from your domain with the header `content-type`. Existing files are not moved: copy the contents of the
`files` volume into the bucket first, with the same paths.

## Billing

1. In Stripe, create the products Solo, Team and Pro, each with a monthly and a yearly price.
2. Put the price IDs into `STRIPE_PRICES`:
   `{"solo":{"month":"price_…","year":"price_…"},"team":{…},"pro":{…}}`
3. Add a webhook for `https://your-domain/api/v1/webhooks/stripe` with the events `customer.subscription.created`,
   `customer.subscription.updated` and `customer.subscription.deleted`. Put its signing secret into
   `STRIPE_WEBHOOK_SECRET`.
4. Switch on the customer portal in Stripe, so that owners can change their card and plan.

Without these values the app works and shows that billing is not set up.

## The phone app

```bash
cd apps/mobile
npx eas-cli login && npx eas-cli init
npx eas-cli env:create --environment production --name EXPO_PUBLIC_API_URL --value https://your-domain --visibility plaintext
npx eas-cli build --platform all --profile production
npx eas-cli submit --platform all
```

The address is built into the app, so a new domain needs a new build.

## How much one server handles

`pnpm --filter @fip/api load` measures it. On a 4-core machine that also ran the database and the test itself:

| Phones                                | Reading, 95% under | Sending 40 inspections, 95% under | Lost or doubled |
| ------------------------------------- | ------------------ | --------------------------------- | --------------- |
| 50 over 30 seconds (500 in 5 minutes) | 30 ms              | 340 ms                            | 0               |
| 500 at the same moment                | 6 s                | 38 s                              | 0               |

At the same moment they wait for each other, but all of them finish on the first try. More API containers behind Caddy
shorten that, because the API keeps nothing in memory between requests.
