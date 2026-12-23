import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openApi } from '../../src/app';
import { Api, expectOk, makeSite, makeUnit, passedItems, Phone, todayIn, type Member } from './harness';

let api: Api;
let a: Member;
let b: Member;
let technician: Member;
const ids: Record<string, string> = {};
let routes: { method: string; path: string }[];

/** Routes that work without a staff session, each for a stated reason. */
const PUBLIC = [
  /^\/health(\/jobs)?$/, // says only whether it works
  /^\/auth\/(signup|verify-email|login|2fa\/.*|refresh|logout|password\/.*|invite\/accept)$/,
  /^\/portal\/auth\/(request|verify)$/,
  /^\/portal\/quote-links\//, // the emailed token is the permission
  /^\/webhooks\/stripe$/, // checked by signature
];

beforeAll(async () => {
  api = await Api.start();
  [a, b] = await Promise.all([api.company('Company A'), api.company('Company B')]);
  technician = await api.member(a, 'technician', 'Tina Tech');
  Object.assign(ids, await makeSite(a));
  ids.unit = await makeUnit(a, ids.site!, { tagCode: 'TAG-A-1' });
  ids.contact = (
    await expectOk(a.call('POST', '/site-contacts', { siteId: ids.site, name: 'Bo', email: 'bo@example.com' }))
  ).body.id;
  ids.visit = (
    await expectOk(a.call('POST', '/visits', { siteId: ids.site, technicianId: technician.id, scheduledOn: todayIn() }))
  ).body.id;
  ids.agreement = (
    await expectOk(
      a.call('POST', '/service-agreements', { siteId: ids.site, frequency: 'monthly', nextVisitOn: '2030-01-01' }),
    )
  ).body.id;
  ids.priceItem = (
    await expectOk(a.call('POST', '/price-items', { name: 'Recharge', kind: 'service', unitPriceCents: 3500 }))
  ).body.id;
  ids.ruleSet = (await expectOk(a.call('GET', '/rule-sets'))).body[0].id;
  ids.inspection = randomUUID();
  ids.deficiency = randomUUID();
  const phone = new Phone(technician);
  const results = await phone.push([
    phone.op('inspection.record', {
      inspectionId: ids.inspection,
      unitId: ids.unit!,
      visitId: ids.visit!,
      service: 'monthly',
      items: passedItems,
    }),
    phone.op('deficiency.record', {
      deficiencyId: ids.deficiency,
      unitId: ids.unit!,
      visitId: ids.visit!,
      inspectionId: null,
      type: 'damaged',
      severity: 'high',
    }),
  ]);
  expect(results.every((r) => r.status === 'applied')).toBe(true);
  ids.quote = (
    await expectOk(
      a.call('POST', '/quotes', {
        siteId: ids.site,
        lines: [{ deficiencyId: ids.deficiency, description: 'Repair', quantity: 1, unitPriceCents: 5000 }],
      }),
    )
  ).body.id;
  const document = openApi(api.app);
  routes = Object.entries(document.paths).flatMap(([path, methods]) =>
    Object.keys(methods).map((method) => ({ method: method.toUpperCase(), path: path.replace('/api/v1', '') })),
  );
});
afterAll(() => api.stop());

describe('every route', () => {
  it('is refused without a session, unless listed as public', async () => {
    expect(routes.length).toBeGreaterThan(70);
    for (const { method, path } of routes) {
      if (PUBLIC.some((p) => p.test(path))) continue;
      const reply = await api.client()(
        method,
        path.replace(/\{\w+\}/g, randomUUID()),
        method === 'GET' ? undefined : {},
      );
      expect({ path, method, status: reply.status }).toEqual({ path, method, status: 401 });
    }
  });

  it("hides company A's records from company B's owner, for every ID in every address", async () => {
    const bodies: Record<string, unknown> = {
      'PATCH /customers/{id}': { name: 'Stolen' },
      'PATCH /sites/{id}': { name: 'Stolen' },
      'PATCH /site-contacts/{id}': { name: 'Stolen' },
      'PATCH /units/{id}': { serial: 'Stolen' },
      'PUT /units/{id}/tag': { tagCode: 'STOLEN-1' },
      'POST /units/{id}/status': { status: 'removed' },
      'PATCH /visits/{id}': { notes: 'Stolen' },
      'POST /visits/{id}/report': { to: ['thief@example.com'] },
      'PUT /service-agreements/{id}': { technicianId: null, frequency: 'annual', nextVisitOn: '2030-01-01' },
      'PUT /price-items/{id}': { name: 'Stolen', kind: 'part', unitPriceCents: 1 },
      'PUT /rule-sets/{id}': { name: 'Stolen', source: 'x', codeEdition: 'x', rules: {} },
      'PATCH /users/{id}': { name: 'Stolen' },
      'POST /inspections/{id}/corrections': { reason: 'x', items: passedItems },
      'POST /quotes/{id}/send': { to: ['thief@example.com'] },
      'PUT /quotes/{id}': { siteId: ids.site, lines: [{ description: 'x', quantity: 1, unitPriceCents: 1 }] },
    };
    const before = await snapshot();
    let checked = 0;
    for (const { method, path } of routes.filter((r) => r.path.includes('{id}') && !r.path.startsWith('/portal'))) {
      for (const id of [...Object.values(ids), a.id]) {
        const reply = await b.call(
          method,
          path.replace('{id}', id),
          method === 'GET' ? undefined : (bodies[`${method} ${path}`] ?? {}),
          { 'idempotency-key': randomUUID() },
        );
        // Lists scoped to a foreign parent may answer 200, but only with nothing in it.
        if (reply.status === 200) expect({ path, body: reply.body }).toEqual({ path, body: { items: [] } });
        else expect({ method, path, status: reply.status }).toEqual({ method, path, status: 404 });
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(200);
    expect(await snapshot()).toEqual(before);
  });

  it("company B's lists hold nothing of company A", async () => {
    for (const { path } of routes.filter(
      (r) =>
        r.method === 'GET' && !r.path.includes('{') && !r.path.startsWith('/portal') && !r.path.startsWith('/health'),
    )) {
      const query =
        path === '/visits'
          ? `?from=${todayIn()}&to=${todayIn()}`
          : path === '/sync/pull'
            ? `?deviceId=${randomUUID()}`
            : path === '/search'
              ? '?q=TAG-A'
              : '';
      const reply = await expectOk(b.call('GET', path + query));
      const text = Buffer.isBuffer(reply.body) ? reply.body.toString() : JSON.stringify(reply.body);
      for (const [name, id] of Object.entries(ids))
        expect({ path, name, leaked: text.includes(id) }).toEqual({ path, name, leaked: false });
      expect(text).not.toContain('Company A');
    }
  });
});

const snapshot = () =>
  api.db.tenant(a.companyId, async (tx) => {
    const tables = [
      'customer',
      'site',
      'site_contact',
      'unit',
      'visit',
      'service_agreement',
      'price_item',
      'rule_set',
      'app_user',
      'inspection',
      'deficiency',
      'quote',
      'quote_line',
    ];
    const rows: Record<string, unknown[]> = {};
    for (const table of tables) rows[table] = (await tx.execute(`select * from ${table} order by id`)).rows;
    return rows;
  });

describe('references into another company', () => {
  it('are refused in request bodies', async () => {
    const mine = await makeSite(b, 'B Site');
    const cases: [string, string, unknown][] = [
      ['POST', '/sites', { customerId: ids.customer, name: 'x', address: 'x' }],
      ['POST', '/units', { siteId: ids.site, type: 'co2' }],
      ['POST', '/site-contacts', { siteId: ids.site, name: 'x', email: 'x@example.com' }],
      ['POST', '/visits', { siteId: ids.site, technicianId: null, scheduledOn: '2030-01-01' }],
      ['POST', '/visits', { siteId: mine.site, technicianId: technician.id, scheduledOn: '2030-01-01' }],
      ['POST', '/quotes', { siteId: ids.site, lines: [{ description: 'x', quantity: 1, unitPriceCents: 1 }] }],
      [
        'POST',
        '/quotes',
        {
          siteId: mine.site,
          lines: [{ deficiencyId: ids.deficiency, description: 'x', quantity: 1, unitPriceCents: 1 }],
        },
      ],
      [
        'POST',
        '/quotes',
        {
          siteId: mine.site,
          lines: [{ priceItemId: ids.priceItem, description: 'x', quantity: 1, unitPriceCents: 1 }],
        },
      ],
      ['POST', '/customers', { name: 'x', ruleSetId: ids.ruleSet }],
      ['POST', '/units/bulk', { unitIds: [ids.unit], changes: { building: 'x' } }],
      ['POST', '/tags/labels', { format: 'avery5160', unitIds: [ids.unit] }],
    ];
    for (const [method, path, body] of cases) {
      const reply = await b.call(method, path, body);
      expect({ path, refused: [404, 422].includes(reply.status), status: reply.status }).toMatchObject({
        path,
        refused: true,
      });
    }
  });

  it('are refused in pushed operations, one by one', async () => {
    const phone = new Phone(b);
    const results = await phone.push([
      phone.op('inspection.record', {
        inspectionId: randomUUID(),
        unitId: ids.unit!,
        visitId: null,
        service: 'monthly',
        items: passedItems,
      }),
      phone.op('unit.update', { unitId: ids.unit!, changes: { serial: 'x' }, base: {} }),
      phone.op('visit.submit', { visitId: ids.visit! }),
      phone.op('deficiency.fix', { deficiencyId: ids.deficiency!, parts: [] }),
      phone.op('unit.create', { unitId: randomUUID(), siteId: ids.site!, type: 'co2' }),
    ]);
    expect(results.map((r) => ('code' in r ? r.code : r.status))).toEqual(Array(5).fill('not_found'));
  });
});

describe('PostgreSQL itself', () => {
  it('shows nothing when no company is set', async () => {
    const { rows } = await api.db.pool.query(
      'select (select count(*) from unit)::int as units, (select count(*) from company)::int as companies',
    );
    expect(rows[0]).toEqual({ units: 0, companies: 0 });
  });
  it('refuses a row for another company', async () => {
    await expect(
      api.db.tenant(b.companyId, (tx) =>
        tx.execute(
          `insert into price_item (company_id, name, kind, unit_price_cents) values ('${a.companyId}', 'x', 'part', 1)`,
        ),
      ),
    ).rejects.toMatchObject({
      cause: { message: expect.stringMatching(/row-level security/) },
    });
  });
  it('covers every table that has a company', async () => {
    const { rows } = await api.db.pool.query(`
      select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r' and not (c.relrowsecurity and c.relforcerowsecurity)`);
    expect(rows.map((r) => r.relname)).toEqual(['stripe_event']);
  });
  it.each(['inspection', 'audit_log', 'sync_operation', 'unit_event', 'rule_set_version'])(
    'refuses to change or delete %s records',
    async (table) => {
      for (const statement of [
        `update ${table} set company_id = company_id`,
        `delete from ${table}`,
        `truncate ${table} cascade`,
      ])
        await expect(api.db.system((tx) => tx.execute(statement))).rejects.toMatchObject({
          cause: { message: expect.stringMatching(/locked/) },
        });
    },
  );
});

describe('roles', () => {
  it('a technician cannot reach office routes', async () => {
    for (const [method, path] of [
      ['GET', '/customers'],
      ['GET', '/due'],
      ['GET', '/audit-log'],
      ['POST', '/users'],
      ['POST', '/customers'],
      ['POST', `/inspections/${ids.inspection}/corrections`],
      ['POST', `/quotes/${ids.quote}/send`],
      ['POST', '/billing/checkout-session'],
    ] as const)
      expect({
        path,
        status: (await technician.call(method, path, method === 'POST' ? {} : undefined)).status,
      }).toEqual({ path, status: 403 });
    expect((await technician.call('GET', '/users')).body).toHaveLength(1);
  });
  it('office staff cannot manage billing', async () => {
    const office = await api.member(a, 'office', 'Olga Office');
    expect((await office.call('POST', '/billing/checkout-session', { plan: 'pro', interval: 'month' })).status).toBe(
      403,
    );
    expect((await a.call('POST', '/billing/checkout-session', { plan: 'pro', interval: 'month' })).body.code).toBe(
      'billing_not_configured',
    );
  });
});
