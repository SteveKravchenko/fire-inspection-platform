import { randomUUID } from 'node:crypto';
import { addDays, addMonths } from '@fip/core';
import Stripe from 'stripe';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BillingService } from '../../src/billing/billing.service';
import { Upkeep } from '../../src/jobs/upkeep';
import { Api, expectOk, makeSite, makeUnit, Phone, todayIn, until, type Call, type Member } from './harness';

const WEBHOOK_SECRET = 'whsec_test_secret';
let api: Api;
let owner: Member;
let tech: Member;
beforeAll(async () => {
  api = await Api.start({
    STRIPE_SECRET_KEY: 'sk_test_not_used',
    STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    STRIPE_PRICES: JSON.stringify({
      solo: { month: 'price_solo_m', year: 'price_solo_y' },
      team: { month: 'price_team_m', year: 'price_team_y' },
      pro: { month: 'price_pro_m', year: 'price_pro_y' },
    }),
  });
  owner = await api.company('Office Fire');
  tech = await api.member(owner, 'technician', 'Terry Tech');
});
afterAll(() => api.stop());

/** Signs the building contact in through the emailed link. */
async function portal(email: string): Promise<Call> {
  await expectOk(api.client()('POST', '/portal/auth/request', { email }));
  const token = await api.tokenFrom(email, /sign-in link/);
  const reply = await expectOk(api.client()('POST', '/portal/auth/verify', { token }));
  expect((await api.client()('POST', '/portal/auth/verify', { token })).status).toBe(410);
  const cookies = reply.headers.getSetCookie().map((c) => c.split(';')[0]!);
  const csrf = cookies.find((c) => c.startsWith('fip_csrf='))!.split('=')[1]!;
  return (method, path, body, headers) =>
    api.client()(method, path, body, { cookie: cookies.join('; '), 'x-csrf-token': csrf, ...headers });
}

describe('quotes and the customer portal', () => {
  let site: string;
  let unit: string;
  let deficiencies: string[];
  let contact: string;
  let quote: { id: string; number: number };
  const key = () => ({ 'idempotency-key': randomUUID() });

  beforeEach(async () => {
    ({ site } = await makeSite(owner, 'Quote Site'));
    unit = await makeUnit(owner, site, { tagCode: `Q-${randomUUID().slice(0, 8)}` });
    contact = `contact-${randomUUID()}@example.com`;
    await expectOk(owner.call('POST', '/site-contacts', { siteId: site, name: 'Cam Contact', email: contact }));
    const phone = new Phone(tech);
    deficiencies = [randomUUID(), randomUUID()];
    await phone.push(
      deficiencies.map((deficiencyId, i) =>
        phone.op('deficiency.record', {
          deficiencyId,
          unitId: unit,
          visitId: null,
          inspectionId: null,
          type: i ? 'damaged' : 'low_pressure',
          severity: 'high',
        }),
      ),
    );
    quote = (
      await expectOk(
        owner.call('POST', '/quotes', {
          siteId: site,
          lines: [
            { deficiencyId: deficiencies[0], description: 'Recharge', quantity: 1, unitPriceCents: 3500 },
            { deficiencyId: deficiencies[1], description: 'Replace', quantity: 2, unitPriceCents: 6000 },
          ],
        }),
      )
    ).body;
  });
  const states = async () =>
    Object.fromEntries(
      (await owner.call('GET', `/deficiencies?siteId=${site}`)).body.items.map((d: { id: string; status: string }) => [
        d.id,
        d.status,
      ]),
    );
  const sendQuote = () => expectOk(owner.call('POST', `/quotes/${quote.id}/send`, { to: [contact] }, key()));

  it('the contact approves one line from the email link; that work is scheduled with the next visit and closed by the fix', async () => {
    await sendQuote();
    expect(await states()).toEqual({ [deficiencies[0]!]: 'quoted', [deficiencies[1]!]: 'quoted' });
    const mail = await api.mail((m) => m.to.includes(contact) && /^Quote/.test(m.subject));
    expect(mail.lines.join(' ')).toContain('$155.00');
    expect(mail.attachments).toHaveLength(1);
    const token = mail.action!.url.split('#')[1]!;
    const link = `/portal/quote-links/${token}`;
    const open = (await expectOk(api.client()('GET', link))).body;
    expect(open).toMatchObject({ open: true, totalCents: 15500, company: { name: 'Office Fire' } });
    const input = { approvedLineIds: [open.lines[0].id], signerName: 'Cam Contact', consent: true };
    const headers = key();
    const [one, two] = await Promise.all([
      api.client()('POST', `${link}/approve`, input, headers),
      api.client()('POST', `${link}/approve`, input, headers),
    ]);
    expect([one.body, two.body]).toEqual(Array(2).fill({ status: 'partially_approved', approvedCents: 3500 }));
    expect((await api.client()('POST', `${link}/approve`, input, key())).body.code).toBe('quote_closed');
    expect(await states()).toEqual({ [deficiencies[0]!]: 'approved', [deficiencies[1]!]: 'open' });
    expect((await owner.call('GET', `/quotes/${quote.id}`)).body).toMatchObject({
      decidedBy: 'Cam Contact',
      decisionIp: expect.stringMatching(/127\.0\.0\.1/),
    });
    await api.mail((m) => m.to.includes(owner.email) && m.subject === `Quote ${quote.number} was answered`);

    const waiting = async () =>
      (await owner.call('GET', '/review')).body.work.filter((w: { siteId: string }) => w.siteId === site);
    expect(await waiting()).toMatchObject([{ description: 'Recharge' }]);
    const visit = (
      await expectOk(owner.call('POST', '/visits', { siteId: site, technicianId: tech.id, scheduledOn: todayIn() }))
    ).body.id;
    expect(await waiting()).toHaveLength(0);
    // The visit ends without the repair, so the work goes back on the list.
    const phone = new Phone(tech);
    await phone.push([phone.op('visit.submit', { visitId: visit })]);
    expect(await waiting()).toHaveLength(1);
    await phone.push([
      phone.op('deficiency.fix', { deficiencyId: deficiencies[0]!, parts: [{ name: 'ABC powder', quantity: 1 }] }),
    ]);
    expect(await waiting()).toHaveLength(0);
    expect((await states())[deficiencies[0]!]).toBe('fixed');
  });

  it('declining needs a reason and reopens the deficiencies', async () => {
    await sendQuote();
    const call = await portal(contact);
    expect((await call('GET', '/portal/quotes')).body.items).toMatchObject([{ id: quote.id, status: 'sent' }]);
    expect(
      (await call('POST', `/portal/quotes/${quote.id}/decline`, { reason: '', signerName: 'Cam' }, key())).status,
    ).toBe(422);
    await expectOk(
      call('POST', `/portal/quotes/${quote.id}/decline`, { reason: 'Too expensive', signerName: 'Cam' }, key()),
    );
    expect(new Set(Object.values(await states()))).toEqual(new Set(['open']));
  });

  it('sending again replaces the link, and a deficiency is on one open quote at a time', async () => {
    await sendQuote();
    const old = await api.tokenFrom(contact, /^Quote/);
    await sendQuote();
    const fresh = await api.tokenFrom(contact, /^Quote/);
    expect((await api.client()('GET', `/portal/quote-links/${old}`)).status).toBe(410);
    expect((await api.client()('GET', `/portal/quote-links/${fresh}`)).status).toBe(200);
    const again = await owner.call('POST', '/quotes', {
      siteId: site,
      lines: [{ deficiencyId: deficiencies[0], description: 'x', quantity: 1, unitPriceCents: 1 }],
    });
    expect(again).toMatchObject({ status: 409, body: { code: 'already_quoted' } });
    expect(
      (
        await owner.call('PUT', `/quotes/${quote.id}`, {
          siteId: site,
          lines: [{ description: 'x', quantity: 1, unitPriceCents: 1 }],
        })
      ).body.code,
    ).toBe('quote_sent');
  });

  it('a contact sees only their own sites, needs the CSRF token, and can ask for service', async () => {
    const other = await makeSite(owner, 'Not Yours');
    const call = await portal(contact);
    expect((await call('GET', '/portal/sites')).body.items.map((s: { id: string }) => s.id)).toEqual([site]);
    expect((await call('GET', `/portal/sites/${other.site}`)).status).toBe(404);
    expect((await call('GET', `/portal/sites/${site}`)).body.units).toHaveLength(1);
    expect((await call('POST', '/portal/requests', { siteId: other.site, message: 'x' })).status).toBe(404);
    expect(
      (await call('POST', '/portal/requests', { siteId: site, message: 'x' }, { 'x-csrf-token': 'wrong' })).body.code,
    ).toBe('csrf');
    await expectOk(call('POST', '/portal/requests', { siteId: site, message: 'The lobby unit was used' }));
    expect((await owner.call('GET', '/review')).body.requests[0]).toMatchObject({
      siteId: site,
      message: 'The lobby unit was used',
    });
    expect((await call('GET', '/customers')).status).toBe(401);
    await expectOk(call('POST', '/portal/auth/logout'));
    expect((await call('GET', '/portal/sites')).status).toBe(401);
  });

  it('asking for a link for an unknown address looks the same and sends nothing', async () => {
    const email = `stranger-${randomUUID()}@example.com`;
    expect(await api.client()('POST', '/portal/auth/request', { email })).toMatchObject({
      status: 202,
      body: { status: 'sent' },
    });
    await new Promise((done) => setTimeout(done, 200));
    expect(api.outbox.some((m) => m.to.includes(email))).toBe(false);
  });
});

describe('import', () => {
  const mapping = {
    customer: 'Client',
    site: 'Location',
    address: 'Address',
    contactEmail: 'Email',
    tagCode: 'Tag',
    type: 'Type',
    manufacturedOn: 'Made',
    lastAnnual: 'Annual',
  };
  const header = 'Client,Location,Address,Email,Tag,Type,Made,Annual';
  const run = (rows: string[], dryRun: boolean) =>
    owner.call('POST', '/imports', { csv: [header, ...rows].join('\n'), mapping, dryRun });
  const tag = randomUUID().slice(0, 8);
  const good = [
    `Import Co,HQ,"5 Elm St, Town",imp@example.com,${tag}-1,ABC,2020,3/4/2026`,
    `Import Co,HQ,"5 Elm St, Town",imp@example.com,${tag}-2,CO2,03/2021,2026-02-01`,
    `import co,Depot,9 Oak St,,${tag}-3,Halotron,2022-05-06,`,
  ];

  it('names the row and column of every problem and saves nothing', async () => {
    const { body } = await run([...good, `,X,Y,,${tag}-1,Laser,31/31/2020,2099-01-01`], false);
    expect(body.imported).toBe(false);
    expect(body.errors.map((e: { row: number; column: string }) => `${e.row} ${e.column}`)).toEqual([
      '5 Client',
      '5 Type',
      '5 Tag',
      '5 Annual',
      '5 Made',
    ]);
    expect((await owner.call('GET', '/customers?q=Import')).body.items).toHaveLength(0);
  });

  it('previews, imports, computes due dates, and refuses the same tags twice', async () => {
    expect((await run(good, true)).body).toMatchObject({
      rows: 3,
      customers: 1,
      sites: 2,
      units: 3,
      errors: [],
      imported: false,
    });
    expect((await run(good, false)).body).toMatchObject({ customers: 1, sites: 2, units: 3, imported: true });
    const { items } = (await owner.call('GET', `/units?q=${tag}`)).body;
    expect(items.map((u: { type: string }) => u.type).sort()).toEqual(['clean_agent', 'co2', 'dry_chemical']);
    expect((await run(good, false)).body.errors).toHaveLength(3);
  });
});

describe('lists', () => {
  it('pages through everything once, and finds text that looks like a wildcard', async () => {
    const name = `Page ${randomUUID().slice(0, 6)}`;
    for (let i = 0; i < 7; i++) await expectOk(owner.call('POST', '/customers', { name: `${name} ${i % 3}` }));
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const { body }: { body: { items: { id: string }[]; nextCursor: string | null } } = await expectOk(
        owner.call(
          'GET',
          `/customers?limit=3&q=${encodeURIComponent(name)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        ),
      );
      seen.push(...body.items.map((c) => c.id));
      cursor = body.nextCursor ?? null;
    } while (cursor);
    expect(seen).toHaveLength(7);
    expect(new Set(seen).size).toBe(7);
    expect((await owner.call('GET', '/customers?q=%25')).body.items).toHaveLength(0);
  });

  it('dashboard, due list, compliance and exports answer with the same numbers', async () => {
    const { site } = await makeSite(owner, 'Numbers, Inc');
    await makeUnit(owner, site, { baseline: { monthly: addDays(todayIn(), -400), annual: addDays(todayIn(), -400) } });
    const { body: dashboard } = await expectOk(owner.call('GET', '/dashboard'));
    const { items } = (await expectOk(owner.call('GET', '/compliance-summary'))).body;
    const sum = (key: string) => items.reduce((n: number, row: Record<string, number>) => n + row[key]!, 0);
    expect({
      overdue: dashboard.overdue,
      inService: dashboard.inService,
      openDeficiencies: dashboard.openDeficiencies,
    }).toEqual({ overdue: sum('overdue'), inService: sum('inService'), openDeficiencies: sum('openDeficiencies') });
    expect(dashboard.overdue).toBeGreaterThan(0);
    const csv = (await expectOk(owner.call('GET', '/exports/compliance.csv'))).body.toString() as string;
    expect(csv).toContain('"Numbers, Inc LLC",1,1,');
    await expectOk(owner.call('GET', `/exports/inspections.csv?from=2020-01-01&to=${todayIn()}`));
  });

  it('prints labels and gives units without a tag a code', async () => {
    const { site } = await makeSite(owner);
    const unit = await makeUnit(owner, site);
    const reply = await expectOk(
      owner.call('POST', '/tags/labels', { format: 'avery5160', unitIds: [unit], blanks: 2 }),
    );
    expect(reply.body.subarray(0, 5).toString()).toBe('%PDF-');
    expect((await owner.call('GET', `/units/${unit}`)).body.tagCode).toBeTruthy();
  });
});

describe('upkeep', () => {
  it('creates agreement visits once, reminds contacts, warns about licenses and expires quotes', async () => {
    const day = todayIn();
    const { site } = await makeSite(owner, 'Agreement Site');
    const unit = await makeUnit(owner, site);
    const contact = `remind-${randomUUID()}@example.com`;
    await expectOk(owner.call('POST', '/site-contacts', { siteId: site, name: 'R', email: contact }));
    await expectOk(
      owner.call('POST', '/service-agreements', {
        siteId: site,
        technicianId: tech.id,
        frequency: 'monthly',
        nextVisitOn: addDays(day, 1),
      }),
    );
    await expectOk(owner.call('PATCH', `/users/${tech.id}`, { licenseExpiresOn: addDays(day, 20) }));
    const deficiencyId = randomUUID();
    const phone = new Phone(tech);
    await phone.push([
      phone.op('deficiency.record', {
        deficiencyId,
        unitId: unit,
        visitId: null,
        inspectionId: null,
        type: 'damaged',
        severity: 'low',
      }),
    ]);
    const quote = (
      await expectOk(
        owner.call('POST', '/quotes', {
          siteId: site,
          lines: [{ deficiencyId, description: 'x', quantity: 1, unitPriceCents: 100 }],
        }),
      )
    ).body.id;
    await expectOk(owner.call('POST', `/quotes/${quote}/send`, { to: [contact] }, { 'idempotency-key': randomUUID() }));
    await api.db.system((tx) =>
      tx.execute(`update quote set expires_on = '${addDays(day, -1)}' where id = '${quote}'`),
    );

    const upkeep = api.app.get(Upkeep);
    await upkeep.run();
    await Promise.all([upkeep.run(), upkeep.run()]);

    const visits = (await owner.call('GET', `/visits?from=${day}&to=${addDays(day, 60)}`)).body.items.filter(
      (v: { siteId: string }) => v.siteId === site,
    );
    const expected = [addDays(day, 1), addMonths(addDays(day, 1), 1)].filter((d) => d <= addDays(day, 35));
    expect(visits.map((v: { scheduledOn: string }) => v.scheduledOn)).toEqual(expected);
    await api.mail((m) => m.to.includes(contact) && /tomorrow/.test(m.subject));
    await api.mail((m) => m.to.includes(tech.email) && /license expires soon/.test(m.subject));
    await until(async () => (await owner.call('GET', `/quotes/${quote}`)).body.status === 'expired');
    expect((await owner.call('GET', `/deficiencies?siteId=${site}`)).body.items[0].status).toBe('open');
    await new Promise((done) => setTimeout(done, 300));
    expect(api.outbox.filter((m) => m.to.includes(contact) && /tomorrow/.test(m.subject))).toHaveLength(1);
    expect(api.outbox.filter((m) => m.to.includes(tech.email) && /license/.test(m.subject))).toHaveLength(1);
  });
});

describe('Stripe webhooks', () => {
  const stripe = new Stripe('sk_test_not_used');
  const send = (event: object, secret = WEBHOOK_SECRET) => {
    const payload = JSON.stringify(event);
    return fetch(`${api.url}/api/v1/webhooks/stripe`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': stripe.webhooks.generateTestHeaderString({ payload, secret }),
      },
      body: payload,
    });
  };
  const subscription = (
    customer: string,
    created: number,
    status: string,
    price = 'price_pro_m',
    type = 'customer.subscription.updated',
  ) => ({
    id: `evt_${randomUUID()}`,
    object: 'event',
    type,
    created,
    data: {
      object: {
        id: `sub_${customer}`,
        object: 'subscription',
        customer,
        status,
        items: { data: [{ price: { id: price }, current_period_end: created + 2_592_000 }] },
      },
    },
  });

  it('checks the signature, survives repeats and wrong order, and applies the plan', async () => {
    const shop = await api.company('Paying Shop');
    const customer = `cus_${randomUUID()}`;
    await api.db.system((tx) =>
      tx.execute(`update company set stripe_customer_id = '${customer}' where id = '${shop.companyId}'`),
    );
    const state = async () =>
      (await expectOk(shop.call('GET', '/company'))).body as { plan: string; subscriptionStatus: string };
    const now = Math.floor(Date.now() / 1000);
    expect((await send(subscription(customer, now, 'active'), 'whsec_forged')).status).toBe(400);

    const pastDue = subscription(customer, now - 60, 'past_due');
    const active = subscription(customer, now, 'active');
    expect(await Promise.all([send(active), send(active), send(active)].map(async (r) => (await r).status))).toEqual([
      200, 200, 200,
    ]);
    await until(async () => (await state()).subscriptionStatus === 'active');
    expect((await state()).plan).toBe('pro');
    // An older event arrives late and must not undo the newer one.
    await send(pastDue);
    const processed = (id: string) =>
      until(
        async () =>
          (
            await api.db.system((tx) =>
              tx.execute(`select 1 from stripe_event where id = '${id}' and processed_at is not null`),
            )
          ).rows.length === 1,
      );
    await processed(pastDue.id);
    expect((await state()).subscriptionStatus).toBe('active');
    expect(await api.app.get(BillingService).process(active.id)).toBe(false);

    const canceled = subscription(customer, now + 60, 'canceled', 'price_pro_m', 'customer.subscription.deleted');
    await send(canceled);
    await processed(canceled.id);
    expect((await state()).subscriptionStatus).toBe('canceled');
    expect((await shop.call('POST', '/customers', { name: 'x' })).body.code).toBe('read_only');
  });
});
