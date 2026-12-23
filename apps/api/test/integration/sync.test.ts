import { randomUUID } from 'node:crypto';
import { addDays, type PullResponse } from '@fip/core';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SyncService } from '../../src/sync/sync.service';
import { Api, expectOk, makeSite, makeUnit, passedItems, Phone, todayIn, until, type Member } from './harness';

let api: Api;
let owner: Member;
let tina: Member;
let tom: Member;
beforeAll(async () => {
  api = await Api.start();
  owner = await api.company('Sync Fire');
  tina = await api.member(owner, 'technician', 'Tina Tech');
  tom = await api.member(owner, 'technician', 'Tom Tech');
});
afterAll(() => api.stop());

const planVisit = async (siteId: string, technicianId: string | null, scheduledOn = todayIn()) =>
  (await expectOk(owner.call('POST', '/visits', { siteId, technicianId, scheduledOn }))).body.id as string;
const inspect = (
  phone: Phone,
  unitId: string,
  visitId: string | null,
  extra: Record<string, unknown> = {},
  at?: Date,
) =>
  phone.op(
    'inspection.record',
    { inspectionId: randomUUID(), unitId, visitId, service: 'monthly', items: passedItems, ...extra },
    at,
  );

describe('push', () => {
  it('applies every operation once, however often and in whatever overlap a phone retries', async () => {
    const { site } = await makeSite(owner);
    const units = await Promise.all([1, 2, 3, 4, 5].map(() => makeUnit(owner, site)));
    const visit = await planVisit(site, tina.id);
    const phone = new Phone(tina);
    const operations = units.map((id) => inspect(phone, id, visit));
    // The answer to the first try is lost, so the phone sends the batch again while the server still works on it.
    const tries = await Promise.all([
      phone.push(operations),
      phone.push(operations),
      phone.push(operations.toReversed()),
    ]);
    for (const { opId } of operations) {
      const statuses = tries.map((results) => results.find((r) => r.opId === opId)!.status);
      expect(statuses.filter((s) => s === 'applied')).toHaveLength(1);
      expect(statuses.filter((s) => s === 'already_applied')).toHaveLength(2);
    }
    const { body } = await expectOk(owner.call('GET', `/inspections?siteId=${site}`));
    expect(body.items).toHaveLength(5);
  });

  it('a bad operation is refused alone and can be sent again after it is put right', async () => {
    const { site } = await makeSite(owner);
    const taken = await makeUnit(owner, site, { tagCode: `TAKEN-${randomUUID()}` });
    const unit = await makeUnit(owner, site);
    const code = (await owner.call('GET', `/units/${taken}`)).body.tagCode as string;
    const phone = new Phone(tina);
    const assign = phone.op('unit.assign_tag', { unitId: unit, tagCode: code });
    const good = inspect(phone, unit, null);
    const first = await phone.push([
      assign,
      { ...good, opId: randomUUID(), payload: { nonsense: true } as never },
      { ...good, opId: randomUUID(), type: 'unit.explode' as never },
      good,
    ]);
    expect(first.map((r) => ('code' in r ? r.code : r.status))).toEqual([
      'tag_in_use',
      'invalid',
      'invalid',
      'applied',
    ]);
    // Nothing of the refused operation was kept, so the same ID works with a free tag.
    const second = await phone.push([{ ...assign, payload: { unitId: unit, tagCode: `FREE-${randomUUID()}` } }, good]);
    expect(second.map((r) => r.status)).toEqual(['applied', 'already_applied']);
  });

  it('a fault on the server halfway keeps the work before it, with its due dates', async () => {
    const { site } = await makeSite(owner);
    const [first, second] = await Promise.all([makeUnit(owner, site), makeUnit(owner, site)]);
    const phone = new Phone(tina);
    const operations = [
      inspect(phone, first, null),
      phone.op('unit.assign_tag', { unitId: second, tagCode: `FAULT-${randomUUID().slice(0, 8)}` }),
      inspect(phone, second, null),
    ];
    const { handlers } = api.app.get(SyncService) as unknown as { handlers: Record<string, () => Promise<void>> };
    const works = handlers['unit.assign_tag']!;
    handlers['unit.assign_tag'] = () => Promise.reject(new Error('A fault made for this test'));
    try {
      await expect(phone.push(operations)).rejects.toThrow();
    } finally {
      handlers['unit.assign_tag'] = works;
    }
    const lastDone = async (id: string) => (await owner.call('GET', `/units/${id}`)).body.lastDone.monthly as string;
    expect(await lastDone(first)).toBe(todayIn());
    expect(await lastDone(second)).toBeUndefined();
    expect((await phone.push(operations)).map((r) => r.status)).toEqual(['already_applied', 'applied', 'applied']);
    expect(await lastDone(second)).toBe(todayIn());
  });

  it('a new inspection moves the due date', async () => {
    const { site } = await makeSite(owner);
    const unit = await makeUnit(owner, site, {
      baseline: { monthly: addDays(todayIn(), -60), annual: addDays(todayIn(), -50) },
    });
    expect((await owner.call('GET', `/units/${unit}`)).body.due).toBe('overdue');
    await new Phone(tina).push([inspect(new Phone(tina), unit, null)]);
    const { body } = await owner.call('GET', `/units/${unit}`);
    expect(body.due).toBe('current');
    expect(body.services.find((s: { service: string }) => s.service === 'monthly').lastDoneOn).toBe(todayIn());
  });

  it('two technicians on the same unit on the same day: both records stay and the office is told', async () => {
    const { site } = await makeSite(owner);
    const unit = await makeUnit(owner, site, { tagCode: `TWICE-${randomUUID().slice(0, 8)}` });
    await new Phone(tina).push([inspect(new Phone(tina), unit, null)]);
    await new Phone(tom).push([inspect(new Phone(tom), unit, null)]);
    expect((await owner.call('GET', `/inspections?siteId=${site}`)).body.items).toHaveLength(2);
    const flags = (await owner.call('GET', '/review')).body.flags.filter((f: { unitId: string }) => f.unitId === unit);
    expect(flags).toHaveLength(1);
    expect(flags[0].detail).toMatch(/Tina Tech and Tom Tech/);
    await expectOk(owner.call('POST', `/review/${flags[0].id}/resolve`));
    expect((await owner.call('GET', '/review')).body.flags.some((f: { id: string }) => f.id === flags[0].id)).toBe(
      false,
    );
  });

  it('two phones edit different fields of one unit: both edits survive, and the overwritten value stays in history', async () => {
    const { site } = await makeSite(owner);
    const unit = await makeUnit(owner, site, { serial: 'S-0', room: '100' });
    const [a, b] = [new Phone(tina), new Phone(tom)];
    const at = Date.now();
    // Tom edited later but synced first.
    await b.push([
      b.op('unit.update', { unitId: unit, changes: { room: '300' }, base: { room: '100' } }, new Date(at - 1000)),
    ]);
    await a.push([
      a.op(
        'unit.update',
        { unitId: unit, changes: { room: '200', serial: 'S-1' }, base: { room: '100', serial: 'S-0' } },
        new Date(at - 60_000),
      ),
    ]);
    const { body } = await owner.call('GET', `/units/${unit}`);
    expect({ room: body.room, serial: body.serial }).toEqual({ room: '300', serial: 'S-1' });
    const { edits } = (await owner.call('GET', `/units/${unit}/history`)).body;
    expect(JSON.stringify(edits)).toContain('200');
  });

  it('flags a wrong phone clock, but keeps the times as recorded', async () => {
    const { site } = await makeSite(owner);
    const visit = await planVisit(site, tina.id);
    const phone = new Phone(tina);
    const wrong = new Date(Date.now() + 3 * 3_600_000);
    await phone.push([phone.op('visit.submit', { visitId: visit }, wrong)], wrong);
    const { body } = await owner.call('GET', `/visits/${visit}`);
    expect(new Date(body.submittedAt).getTime()).toBe(wrong.getTime());
    expect(body.flags[0].detail).toMatch(/180 minutes ahead/);
  });

  it('swapping a unit keeps both histories and closes the open deficiency', async () => {
    const { site } = await makeSite(owner);
    const old = await makeUnit(owner, site, { building: 'B', floor: '2', room: '210', spot: 'By the stairs' });
    const phone = new Phone(tina);
    const [newUnitId, deficiencyId] = [randomUUID(), randomUUID()];
    const results = await phone.push([
      phone.op('deficiency.record', {
        deficiencyId,
        unitId: old,
        visitId: null,
        inspectionId: null,
        type: 'low_pressure',
        severity: 'high',
      }),
      phone.op('unit.swap', {
        oldUnitId: old,
        newUnitId,
        newUnit: { type: 'co2', serial: 'NEW-1', manufacturedOn: '2026-01-01' },
      }),
    ]);
    expect(results.map((r) => r.status)).toEqual(['applied', 'applied']);
    expect((await owner.call('GET', `/units/${old}`)).body.status).toBe('out_of_service');
    expect((await owner.call('GET', `/units/${newUnitId}`)).body).toMatchObject({
      status: 'in_service',
      building: 'B',
      room: '210',
      spot: 'By the stairs',
      type: 'co2',
    });
    expect((await owner.call('GET', `/deficiencies?siteId=${site}`)).body.items[0]).toMatchObject({
      id: deficiencyId,
      status: 'fixed',
    });
  });

  it('a missing unit gets a deficiency and leaves the due list', async () => {
    const { site } = await makeSite(owner);
    const unit = await makeUnit(owner, site);
    const phone = new Phone(tina);
    await phone.push([phone.op('unit.missing', { unitId: unit, visitId: null, deficiencyId: randomUUID() })]);
    expect((await owner.call('GET', `/units/${unit}`)).body.status).toBe('missing');
    expect((await owner.call('GET', '/due')).body.items.some((s: { siteId: string }) => s.siteId === site)).toBe(false);
  });

  it('turns away an app that is too old', async () => {
    const reply = await tina.call('POST', '/sync/push', {
      protocol: -1,
      deviceId: randomUUID(),
      sentAt: new Date().toISOString(),
      operations: [inspect(new Phone(tina), randomUUID(), null)],
    });
    expect(reply).toMatchObject({ status: 426, body: { code: 'update_required' } });
  });
});

describe('pull', () => {
  it('sends whole sites first, then only what changed, and drops sites without a visit', async () => {
    const one = await makeSite(owner, 'First Site');
    const two = await makeSite(owner, 'Second Site');
    const units = await Promise.all([makeUnit(owner, one.site), makeUnit(owner, one.site)]);
    await makeUnit(owner, two.site);
    const visit = await planVisit(one.site, tom.id);
    const phone = new Phone(tom);
    const first = await phone.pull();
    expect(first).toMatchObject({ reset: true, removedSiteIds: [] });
    expect(first.sites.map((s) => s.id)).toEqual([one.site]);
    expect(first.units.map((u) => u.id).sort()).toEqual(units.toSorted());
    expect(first.ruleSets).toHaveLength(1);

    const quiet = await phone.pull();
    expect(quiet).toMatchObject({ reset: false, sites: [], units: [], ruleSets: null, priceItems: null });
    expect(quiet.visits.map((v) => v.id)).toEqual([visit]);

    await expectOk(owner.call('PATCH', `/units/${units[0]}`, { room: '7' }));
    expect((await phone.pull()).units.map((u) => [u.id, u.room])).toEqual([[units[0], '7']]);

    await planVisit(two.site, tom.id);
    await expectOk(owner.call('PATCH', `/visits/${visit}`, { status: 'cancelled' }));
    const moved = await phone.pull();
    expect(moved.sites.map((s) => s.id)).toEqual([two.site]);
    expect(moved.removedSiteIds).toEqual([one.site]);
    expect(moved.units).toHaveLength(1);
  });

  it('a rule set chosen for the customer reaches the phone with its sites', async () => {
    const { site, customer } = await makeSite(owner);
    await planVisit(site, tom.id);
    const phone = new Phone(tom);
    await phone.pull();
    const [standard] = (await owner.call('GET', '/rule-sets')).body;
    const { id } = (
      await expectOk(
        owner.call('POST', '/rule-sets', {
          name: 'County rules',
          source: 'County fire code',
          codeEdition: '2024',
          rules: standard.rules,
        }),
      )
    ).body;
    await expectOk(owner.call('PATCH', `/customers/${customer}`, { ruleSetId: id }));
    const next = await phone.pull();
    expect(next.ruleSets).toHaveLength(2);
    expect(next.sites).toMatchObject([{ id: site, ruleSetId: id }]);
  });

  it('never skips a row written by a slow transaction that commits after the cursor was taken', async () => {
    const { site } = await makeSite(owner);
    const [slow, fast] = await Promise.all([makeUnit(owner, site), makeUnit(owner, site)]);
    await planVisit(site, tom.id);
    const phone = new Phone(tom);
    await phone.pull();
    let release!: () => void;
    const held = new Promise<void>((done) => (release = done));
    let started!: () => void;
    const running = new Promise<void>((done) => (started = done));
    const transaction = api.db.tenant(owner.companyId, async (tx) => {
      await tx.execute(`update unit set room = 'slow' where id = '${slow}'`);
      started();
      await held;
    });
    await running;
    await expectOk(owner.call('PATCH', `/units/${fast}`, { room: 'fast' }));
    expect((await phone.pull()).units.map((u) => u.room)).toEqual(['fast']);
    release();
    await transaction;
    expect((await phone.pull()).units.find((u) => u.id === slow)?.room).toBe('slow');
  });

  it('starts over after a restore, and does not keep sending rows whose number lies ahead of the new database', async () => {
    const { site } = await makeSite(owner);
    const unit = await makeUnit(owner, site);
    await planVisit(site, tom.id);
    const phone = new Phone(tom);
    await phone.pull();
    expect((await phone.pull()).reset).toBe(false);

    // A restored row: written by a transaction that this database has not reached.
    await api.db.system(async (tx) => {
      await tx.execute(sql`alter table unit disable trigger stamp_sync`);
      await tx.execute(sql`update unit set sync_xid = '999999999999' where id = ${unit}`);
      await tx.execute(sql`alter table unit enable trigger stamp_sync`);
    });
    const { origin } = api.db;
    api.db.origin = () => Promise.resolve('0badcafe');
    try {
      const again = await phone.pull();
      expect(again.reset).toBe(true);
      expect(again.units.map((u) => u.id)).toContain(unit);
      expect((await phone.pull()).units.map((u) => u.id)).not.toContain(unit);
      await expectOk(owner.call('PATCH', `/units/${unit}`, { room: 'after the restore' }));
      expect((await phone.pull()).units.find((u) => u.id === unit)?.room).toBe('after the restore');
    } finally {
      api.db.origin = origin;
    }
  });

  it('starts over when the cursor is damaged', async () => {
    const phone = new Phone(tom);
    phone.cursor = 'not a cursor';
    expect((await phone.pull()).reset).toBe(true);
  });
});

describe('photos and the report', () => {
  let visit: string;
  let site: string;
  let unit: string;
  const photo = randomUUID();
  const mailTo = `manager-${randomUUID()}@example.com`;
  const reports = async () =>
    (await expectOk(owner.call('GET', `/visits/${visit}/reports`))).body.items as {
      id: string;
      version: number;
      sentTo: string[];
    }[];

  it('waits for the last photo, then emails one PDF to the site contacts', async () => {
    ({ site } = await makeSite(owner, 'Report <Site> & Co'));
    unit = await makeUnit(owner, site, { tagCode: `REP-${randomUUID().slice(0, 8)}` });
    await expectOk(owner.call('POST', '/site-contacts', { siteId: site, name: 'Mia Manager', email: mailTo }));
    visit = await planVisit(site, tina.id);
    const phone = new Phone(tina);
    const signature = randomUUID();
    await phone.push([
      phone.op('visit.check_in', { visitId: visit, lat: 40.1, lng: -74.2 }),
      inspect(phone, unit, visit, { items: [passedItems[0]!, { key: 'gauge', passed: false, note: 'In the red' }] }),
      phone.op('deficiency.record', {
        deficiencyId: randomUUID(),
        unitId: unit,
        visitId: visit,
        inspectionId: null,
        type: 'low_pressure',
        severity: 'high',
        photoIds: [photo],
      }),
      phone.op('signature.capture', {
        signatureId: randomUUID(),
        visitId: visit,
        role: 'customer',
        signerName: 'Mia Manager',
        fileId: signature,
      }),
      phone.op('visit.submit', { visitId: visit }),
    ]);
    await phone.upload(signature, 'signature');
    await new Promise((done) => setTimeout(done, 500));
    expect(await reports()).toHaveLength(0);
    await phone.upload(photo);
    const mail = await api.mail((m) => m.to.includes(mailTo));
    expect(mail.subject).toMatch(/^Inspection report: Report <Site> & Co, /);
    expect(mail.lines.join(' ')).toMatch(/need attention/);
    expect(await reports()).toMatchObject([{ version: 1, sentTo: [mailTo] }]);
    const pdf = await owner.call('GET', `/reports/${(await reports())[0]!.id}/pdf`);
    expect(pdf.body.subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('uploading the photo again changes nothing', async () => {
    await new Phone(tina).upload(photo);
    await new Promise((done) => setTimeout(done, 500));
    expect(await reports()).toHaveLength(1);
  });

  it('a correction keeps the original, moves into a new report version, and is sent once per key', async () => {
    const original = (await owner.call('GET', `/visits/${visit}`)).body.inspections[0];
    const correction = { reason: 'Wrong unit was marked', items: passedItems, note: '' };
    const { id } = (await expectOk(owner.call('POST', `/inspections/${original.id}/corrections`, correction))).body;
    expect(await owner.call('POST', `/inspections/${original.id}/corrections`, correction)).toMatchObject({
      status: 409,
      body: { code: 'already_corrected' },
    });
    const { inspections } = (await owner.call('GET', `/units/${unit}/history`)).body;
    expect(inspections).toHaveLength(2);
    expect(inspections.find((i: { id: string }) => i.id === original.id)).toMatchObject({ passed: false });
    expect(inspections.find((i: { id: string }) => i.id === id)).toMatchObject({
      passed: true,
      correctsId: original.id,
      correctionReason: correction.reason,
    });

    const send = (key?: string) =>
      owner.call(
        'POST',
        `/visits/${visit}/report`,
        { to: ['boss@example.com'] },
        key ? { 'idempotency-key': key } : {},
      );
    expect((await send()).status).toBe(400);
    const key = randomUUID();
    const first = await expectOk(send(key));
    expect(first.body).toEqual({ version: 2, sentTo: ['boss@example.com'] });
    expect((await expectOk(send(key))).body).toEqual(first.body);
    expect(await reports()).toHaveLength(2);
    await until(() => api.outbox.filter((m) => m.to.includes('boss@example.com')).length === 1);
  });

  it('files need the right link', async () => {
    const target = (
      await expectOk(
        tina.call('POST', '/files/presign', {
          fileId: randomUUID(),
          kind: 'photo',
          contentType: 'image/png',
          sizeBytes: 10,
        }),
      )
    ).body;
    const tampered = target.url.replace(/.$/, (c: string) => (c === 'a' ? 'b' : 'a'));
    expect((await fetch(tampered, { method: 'PUT', body: new Uint8Array(10), headers: target.headers })).status).toBe(
      403,
    );
    expect(
      (await fetch(target.url, { method: 'PUT', body: new Uint8Array(5000), headers: target.headers })).status,
    ).toBeGreaterThanOrEqual(400);
  });
});

it('the phone sees records of other technicians on the same site', async () => {
  const { site } = await makeSite(owner);
  const unit = await makeUnit(owner, site);
  await planVisit(site, tom.id);
  await new Phone(tina).push([inspect(new Phone(tina), unit, null)]);
  const pulled: PullResponse = await new Phone(tom).pull();
  expect(pulled.inspections.filter((i) => i.unitId === unit)).toMatchObject([
    { technicianName: 'Tina Tech', passed: true },
  ]);
});
