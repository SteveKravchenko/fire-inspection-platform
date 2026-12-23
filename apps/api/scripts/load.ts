import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { addDays, CHECKLISTS, DEFAULT_RULE_SET, type OperationResult, type PullResponse } from '@fip/core';
import { sql } from 'drizzle-orm';
import { createApp } from '../src/app';
import { Tokens } from '../src/common/auth';
import { loadConfig } from '../src/config';
import { Db } from '../src/db/db';
import * as t from '../src/db/schema';

/**
 * Many phones that get signal: each downloads its sites, sends a day of work, sends it again as if the answer got lost,
 * and downloads what changed. Then the database is checked: every inspection is there exactly once. Uses the built API and
 * a test database, which it fills.
 *
 *   pnpm --filter @fip/api build
 *   pnpm --filter @fip/api load 500       500 phones at the same moment
 *   pnpm --filter @fip/api load 50 30     50 phones over 30 seconds, as many a second as 500 phones over 5 minutes
 */
const PHONES = Number(process.argv[2] ?? 500);
const SPREAD_SECONDS = Number(process.argv[3] ?? 0);
const PER_COMPANY = 25;
const UNITS_PER_SITE = 38;
const PORT = 4200;
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://fip_app:fip_app@127.0.0.1:5432/fip_test';
if (!/test/.test(new URL(process.env.DATABASE_URL).pathname)) throw new Error('Use a database with "test" in its name');
process.env.QUEUE_PREFIX = `load-${process.pid}`;

const app = await createApp(loadConfig());
const [db, tokens] = [app.get(Db), app.get(Tokens)];
const today = new Date().toISOString().slice(0, 10);
interface Device {
  id: string;
  token: string;
  visitId: string;
  siteId: string;
  companyId: string;
}
const devices: Device[] = [];
for (let c = 0; c < PHONES / PER_COMPANY; c++)
  await db.system(async (tx) => {
    const [companyId, ruleSetId, customerId] = [randomUUID(), randomUUID(), randomUUID()];
    await tx.insert(t.company).values({
      id: companyId,
      name: `Load ${c}`,
      timezone: 'UTC',
      plan: 'pro',
      trialEndsAt: new Date(Date.now() + 86_400_000),
    });
    await tx.insert(t.ruleSet).values({ id: ruleSetId, companyId, ...DEFAULT_RULE_SET });
    await tx
      .update(t.company)
      .set({ defaultRuleSetId: ruleSetId })
      .where(sql`id = ${companyId}`);
    await tx.insert(t.customer).values({ id: customerId, companyId, name: 'Load customer' });
    const people = Array.from({ length: PER_COMPANY }, () => ({
      userId: randomUUID(),
      sessionId: randomUUID(),
      siteId: randomUUID(),
      visitId: randomUUID(),
    }));
    await tx.insert(t.appUser).values(
      people.map((p) => ({
        id: p.userId,
        companyId,
        email: `${p.userId}@example.com`,
        name: 'Load Technician',
        role: 'technician' as const,
        emailVerifiedAt: new Date(),
      })),
    );
    await tx.insert(t.session).values(
      people.map((p) => ({
        id: p.sessionId,
        companyId,
        userId: p.userId,
        secretHash: p.sessionId,
        mobile: true,
        expiresAt: new Date(Date.now() + 86_400_000),
      })),
    );
    await tx
      .insert(t.site)
      .values(people.map((p) => ({ id: p.siteId, companyId, customerId, name: 'Load site', address: '1 Load St' })));
    await tx.insert(t.unit).values(
      people.flatMap((p) =>
        Array.from({ length: UNITS_PER_SITE }, (_, i) => ({
          companyId,
          siteId: p.siteId,
          tagCode: `L-${i}-${p.siteId.slice(0, 8)}`,
          type: 'dry_chemical' as const,
          manufacturedOn: '2024-01-01',
          inServiceOn: addDays(today, -60),
        })),
      ),
    );
    await tx
      .insert(t.visit)
      .values(
        people.map((p) => ({ id: p.visitId, companyId, siteId: p.siteId, technicianId: p.userId, scheduledOn: today })),
      );
    for (const p of people)
      devices.push({
        id: randomUUID(),
        companyId,
        siteId: p.siteId,
        visitId: p.visitId,
        token: await tokens.issue('access', { sub: p.userId, cid: companyId, sid: p.sessionId }, '15m'),
      });
  });
await db.system((tx) => tx.execute(sql`analyze`));

const server = spawn(process.execPath, ['dist/main.js'], {
  env: { ...process.env, PORT: String(PORT), RATE_LIMIT_PER_MINUTE: '1000000', LOG_LEVEL: 'warn', RUN: 'api' },
  stdio: ['ignore', 'inherit', 'inherit'],
});
const url = `http://127.0.0.1:${PORT}/api/v1`;
for (let i = 0; i < 100; i++) {
  if (
    await fetch(`${url}/health`).then(
      (r) => r.ok,
      () => false,
    )
  )
    break;
  await new Promise((resolve) => setTimeout(resolve, 100));
}

const timings: Record<string, number[]> = { 'first pull': [], push: [], 'same push again': [], 'second pull': [] };
let failures = 0;
async function call<T>(name: string, device: Device, path: string, body?: unknown): Promise<T> {
  const start = performance.now();
  const res = await fetch(`${url}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${device.token}`, 'x-client': 'mobile', 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  timings[name]!.push(performance.now() - start);
  if (!res.ok) throw new Error(`${name}: ${res.status} ${text.slice(0, 200)}`);
  return JSON.parse(text) as T;
}
const started = performance.now();
await Promise.all(
  devices.map(async (device, i) => {
    await new Promise((resolve) => setTimeout(resolve, (i / PHONES) * SPREAD_SECONDS * 1000));
    try {
      const pull = await call<PullResponse>('first pull', device, `/sync/pull?deviceId=${device.id}`);
      if (pull.units.length !== UNITS_PER_SITE) throw new Error(`Got ${pull.units.length} units`);
      const op = (type: string, payload: unknown) => ({
        opId: randomUUID(),
        type,
        deviceTime: new Date().toISOString(),
        payload,
      });
      const items = CHECKLISTS.monthly.map(({ key }) => ({ key, passed: true }));
      const operations = [
        op('visit.check_in', { visitId: device.visitId, lat: null, lng: null }),
        ...pull.units.map((unit) =>
          op('inspection.record', {
            inspectionId: randomUUID(),
            unitId: unit.id,
            visitId: device.visitId,
            service: 'monthly',
            items,
          }),
        ),
        op('visit.submit', { visitId: device.visitId }),
      ];
      const body = () => ({ protocol: 1, deviceId: device.id, sentAt: new Date().toISOString(), operations });
      for (const [name, wanted] of [
        ['push', 'applied'],
        ['same push again', 'already_applied'],
      ] as const) {
        const { results } = await call<{ results: OperationResult[] }>(name, device, '/sync/push', body());
        const other = results.find((result) => result.status !== wanted);
        if (other || results.length !== operations.length) throw new Error(`${name}: ${JSON.stringify(other)}`);
      }
      const next = await call<PullResponse>(
        'second pull',
        device,
        `/sync/pull?deviceId=${device.id}&cursor=${pull.cursor}`,
      );
      if (next.reset || next.units.filter((unit) => unit.lastDone.monthly === today).length !== UNITS_PER_SITE)
        throw new Error('The second pull misses the work');
    } catch (error) {
      if (failures++ < 5) console.error(error);
    }
  }),
);
const seconds = (performance.now() - started) / 1000;
server.kill();
const { rows } = await db.system((tx) =>
  tx.execute<{ n: number; units: number }>(
    sql`select count(*)::int as n, count(distinct unit_id)::int as units from inspection where visit_id in ${devices.map((device) => device.visitId)}`,
  ),
);
await app.close();

console.table(
  Object.fromEntries(
    Object.entries(timings).map(([name, list]) => {
      const sorted = list.sort((a, b) => a - b);
      const at = (share: number) =>
        Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0);
      return [name, { requests: sorted.length, 'p50 ms': at(0.5), 'p95 ms': at(0.95), 'max ms': at(1) }];
    }),
  ),
);
const expected = PHONES * UNITS_PER_SITE;
console.log(
  `${PHONES} phones finished in ${seconds.toFixed(1)} s, ${failures} failed. ${rows[0]!.n} inspections on ${rows[0]!.units} units, expected ${expected}.`,
);
process.exit(failures === 0 && rows[0]!.n === expected && rows[0]!.units === expected ? 0 : 1);
