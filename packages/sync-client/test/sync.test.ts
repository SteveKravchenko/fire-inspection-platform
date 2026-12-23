import { deflateSync, inflateSync } from 'node:zlib';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as fc from 'fast-check';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fromBase64, LocalStore, migrate, servicesDue, signaturePng, SyncEngine, type Draft } from '../src/index';
import { openNodeDatabase } from '../src/node';
import { FakeServer, newId, uuid, VISIT, type Fault } from './fake-server';

let clock = Date.parse('2026-06-01T14:00:00Z');
const time = { now: () => new Date((clock += 1000)), newId };
async function phone(server: FakeServer, path?: string) {
  const store = await LocalStore.open(openNodeDatabase(path), time);
  return { store, engine: new SyncEngine(store, server.transport()) };
}
const inspect = (unitId: string, passed = true, inspectionId = newId()): Draft => ({
  type: 'inspection.record',
  payload: { inspectionId, unitId, visitId: VISIT, service: 'monthly', items: [{ key: 'gauge', passed }] },
});

describe('a technician without signal', () => {
  let server: FakeServer;
  let unit: string;
  beforeEach(() => {
    server = new FakeServer();
    unit = server.addUnit(10, 'TAG-10');
  });

  it('records a whole visit offline and sends all of it once (MOB-SYNC-01)', async () => {
    const ids = Array.from({ length: 30 }, (_, i) => server.addUnit(100 + i, `T-${i}`));
    const { store, engine } = await phone(server);
    await engine.sync();
    await store.record([{ type: 'visit.check_in', payload: { visitId: VISIT, lat: null, lng: null } }]);
    for (const id of ids) await store.record([inspect(id)]);
    const fileId = newId();
    await store.record(
      [
        {
          type: 'signature.capture',
          payload: { signatureId: newId(), visitId: VISIT, role: 'customer', signerName: 'Mia', fileId },
        },
        { type: 'visit.submit', payload: { visitId: VISIT } },
      ],
      [{ id: fileId, kind: 'signature', contentType: 'image/png', bytes: new Uint8Array([1, 2, 3]) }],
    );
    expect(await store.summary()).toMatchObject({ waiting: 33, files: 1, units: 31 });
    expect((await store.visit(VISIT))!.status).toBe('submitted');
    expect(await store.signatures(VISIT)).toHaveLength(1);

    server.faults = ['before'];
    expect(await engine.sync()).toMatchObject({ running: false, problem: 'offline' });
    expect(await store.summary()).toMatchObject({ waiting: 33, files: 1 });

    expect(await engine.sync()).toMatchObject({ problem: null });
    expect(await store.summary()).toMatchObject({ waiting: 0, rejected: 0, files: 0 });
    expect(server.inspections).toHaveLength(30);
    expect(server.files.get(fileId)).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('shows new due dates at once, worked out with the company rules', async () => {
    const { store, engine } = await phone(server);
    await engine.sync();
    expect((await store.unit(unit))!.dueStatus).toBe('overdue');
    expect(servicesDue((await store.unit(unit))!, await store.today()).map((due) => due.service)).toContain('monthly');
    await store.record([inspect(unit, false)]);
    const after = (await store.unit(unit))!;
    expect(after.lastDone.monthly).toBe('2026-06-01');
    expect(after.due.find((due) => due.service === 'monthly')!.dueOn).toBe('2026-07-01');
    // A test that failed does not restart a multi-year interval.
    await store.record([
      {
        type: 'inspection.record',
        payload: {
          inspectionId: newId(),
          unitId: unit,
          visitId: null,
          service: 'hydrostatic',
          items: [{ key: 'pressure_test', passed: false }],
        },
      },
    ]);
    expect((await store.unit(unit))!.lastDone.hydrostatic).toBeUndefined();
    expect(await store.inspections(unit)).toHaveLength(2);
    expect(await store.unsentIds()).toContain(unit);
  });

  it('swaps, moves, adds, tags and loses units', async () => {
    const { store, engine } = await phone(server);
    await engine.sync();
    const [deficiency, added, spare] = [newId(), newId(), newId()];
    await store.record([
      {
        type: 'deficiency.record',
        payload: {
          deficiencyId: deficiency,
          unitId: unit,
          visitId: null,
          inspectionId: null,
          type: 'low_pressure',
          severity: 'high',
        },
      },
    ]);
    expect((await store.unit(unit))!.openDeficiencies).toBe(1);
    await store.record([
      { type: 'unit.swap', payload: { oldUnitId: unit, newUnitId: spare, newUnit: { type: 'co2', tagCode: 'NEW-1' } } },
    ]);
    expect(await store.unit(unit)).toMatchObject({ status: 'out_of_service', openDeficiencies: 0 });
    expect(await store.unitByTag('NEW-1')).toMatchObject({
      id: spare,
      building: 'Main',
      floor: '1',
      status: 'in_service',
    });
    await store.record([{ type: 'unit.swap', payload: { oldUnitId: spare, newUnitId: unit, newUnit: null } }]);
    expect(await store.unit(unit)).toMatchObject({ status: 'in_service' });
    await store.record([
      { type: 'unit.create', payload: { unitId: added, siteId: uuid(1), type: 'water', building: 'Annex' } },
    ]);
    await store.record([{ type: 'unit.assign_tag', payload: { unitId: added, tagCode: 'ANNEX-1' } }]);
    await store.record([
      { type: 'unit.update', payload: { unitId: added, changes: { room: 'Hall' }, base: { room: '' } } },
    ]);
    expect(await store.unitByTag('ANNEX-1')).toMatchObject({ room: 'Hall' });
    await store.record([{ type: 'unit.missing', payload: { unitId: added, visitId: VISIT, deficiencyId: newId() } }]);
    expect(await store.unit(added)).toMatchObject({ status: 'missing', openDeficiencies: 1, due: [] });
    await store.record([inspect(added)]);
    expect((await store.unit(added))!.status).toBe('in_service');
    const [open] = await store.deficiencies(added);
    await store.record([
      { type: 'deficiency.fix', payload: { deficiencyId: open!.id, parts: [{ name: 'Seal', quantity: 1 }] } },
    ]);
    expect(await store.deficiencies(added)).toEqual([]);
    expect((await store.units(uuid(1))).map((u) => u.building)).toEqual(['Annex', 'Main', 'Main']);
  });

  it('keeps nothing of an operation that is not valid', async () => {
    const { store, engine } = await phone(server);
    await engine.sync();
    expect(() => store.record([inspect('not-an-id')])).toThrow('unitId');
    expect(await store.queue()).toEqual([]);
  });
});

describe('when the server refuses or fails', () => {
  it('keeps a refused unit and the work on it, and sends both after a new tag is given', async () => {
    const server = new FakeServer();
    server.addUnit(10, 'TAKEN');
    const { store, engine } = await phone(server);
    await engine.sync();
    const id = newId();
    await store.record([
      { type: 'unit.create', payload: { unitId: id, siteId: uuid(1), type: 'co2', tagCode: 'TAKEN' } },
    ]);
    await store.record([inspect(id)]);
    expect((await engine.sync()).problem).toBeNull();
    const refused = await store.queue('rejected');
    expect(refused.map((op) => op.code)).toEqual(['tag_in_use', 'not_found']);
    // The phone shows what the server has, not the unit it refused.
    expect(await store.unit(id)).toBeNull();
    await store.retryRejected({ opId: refused[0]!.opId, tagCode: 'FREE' });
    expect(await store.unitByTag('FREE')).toMatchObject({ id });
    await engine.sync();
    expect(await store.queue()).toEqual([]);
    expect(server.inspections).toHaveLength(1);
    expect(server.units.get(id)!.tagCode).toBe('FREE');
  });

  it('only deletes refused work when told to', async () => {
    const server = new FakeServer();
    const { store, engine } = await phone(server);
    await engine.sync();
    const [opId] = await store.record([inspect(newId())]);
    await store.discard(opId!);
    expect(await store.queue('waiting')).toHaveLength(1);
    await engine.sync();
    await store.discard(opId!);
    expect(await store.queue()).toEqual([]);
  });

  it('sets aside an operation that keeps breaking the server and sends the rest', async () => {
    const server = new FakeServer();
    const unit = server.addUnit(10, 'A');
    const { store, engine } = await phone(server);
    await engine.sync();
    await store.record([inspect(unit)]);
    await store.record([{ type: 'unit.update', payload: { unitId: unit, changes: { room: 'X' }, base: {} } }]);
    await store.record([inspect(unit)]);
    server.poison = 'unit.update';
    for (let i = 0; i < 3; i++) await engine.sync();
    expect(server.inspections).toHaveLength(2);
    expect(await store.queue()).toMatchObject([{ type: 'unit.update', state: 'rejected', code: 'server_error' }]);
    server.poison = '';
    await store.retryRejected();
    await engine.sync();
    expect(server.units.get(unit)!.room).toBe('X');
  });

  it.each([
    [401, 'signed_out'],
    [426, 'update_required'],
    [503, 'server'],
  ])('stops on %i without touching the queue', async (status, problem) => {
    const server = new FakeServer();
    const unit = server.addUnit(10, 'A');
    const { store, engine } = await phone(server);
    await engine.sync();
    await store.record([inspect(unit)]);
    server.faults = [status];
    expect((await engine.sync()).problem).toBe(problem);
    expect(await store.queue('waiting')).toHaveLength(1);
  });

  it('tries a photo again after a failed upload without sending it twice', async () => {
    const server = new FakeServer();
    const { store, engine } = await phone(server);
    await engine.sync();
    const id = newId();
    await store.record([], [{ id, kind: 'photo', contentType: 'image/jpeg', bytes: new Uint8Array(50) }]);
    server.faults = ['none', 403];
    expect((await engine.sync()).problem).toBe('server');
    expect(await store.files()).toMatchObject([{ id, attempts: 1, reason: 'upload: 403', size: 50 }]);
    // The server has it, but the phone never heard so.
    server.faults = ['none', 'none', 'after'];
    expect((await engine.sync()).problem).toBe('offline');
    server.files.clear();
    expect((await engine.sync()).problem).toBeNull();
    expect(await store.files()).toEqual([]);
    expect(server.files.size).toBe(0);
  });
});

describe('the phone itself', () => {
  it('still has unsent work after the app was closed, updated or signed out', async () => {
    const server = new FakeServer();
    const unit = server.addUnit(10, 'A');
    const path = join(mkdtempSync(join(tmpdir(), 'fip-')), 'phone.db');
    const first = await phone(server, path);
    await first.engine.sync();
    const device = await first.store.deviceId();
    await first.store.record([inspect(unit)]);
    await first.store.forgetRecords();
    await first.store.close();
    // The next version of the app changes the database.
    const db = openNodeDatabase(path);
    const { MIGRATIONS } = await import('../src/index');
    await migrate(db, [...MIGRATIONS, 'ALTER TABLE record ADD COLUMN note TEXT']);
    await db.close();
    const second = await phone(server, path);
    expect(await second.store.deviceId()).toBe(device);
    expect(await second.store.unit(unit)).toBeNull();
    await second.engine.sync();
    expect(server.inspections).toHaveLength(1);
    expect(await second.store.unit(unit)).not.toBeNull();
  });

  it('runs one sync at a time and picks up work recorded meanwhile', async () => {
    const server = new FakeServer();
    const unit = server.addUnit(10, 'A');
    const { store, engine } = await phone(server);
    const heard = vi.fn();
    const stop = engine.subscribe(heard);
    store.subscribe(heard);
    const running = engine.sync();
    await store.record([inspect(unit)]);
    await Promise.all([running, engine.sync(), engine.sync()]);
    expect(server.inspections).toHaveLength(1);
    expect(await store.queue()).toEqual([]);
    expect(heard).toHaveBeenCalled();
    stop();
  });

  it('still shows work recorded while the answer was on its way', async () => {
    const server = new FakeServer();
    const unit = server.addUnit(10, 'A');
    const { store } = await phone(server);
    const inner = server.transport();
    const engine = new SyncEngine(store, {
      ...inner,
      request: async (method, path, body) => {
        const reply = await inner.request(method, path, body);
        if (path.startsWith('/sync/pull') && (await store.unit(unit)))
          await store.record([{ type: 'unit.update', payload: { unitId: unit, changes: { room: 'New' }, base: {} } }]);
        return reply;
      },
    });
    await engine.sync();
    server.units.set(unit, { ...server.units.get(unit)!, floor: '9', v: server.version++ });
    await engine.sync();
    expect(await store.queue('waiting')).toHaveLength(1);
    expect(await store.unit(unit)).toMatchObject({ room: 'New', floor: '9' });
  });

  it('says when the app is too old', async () => {
    const server = new FakeServer();
    server.minimumProtocol = 2;
    const { engine } = await phone(server);
    expect((await engine.sync()).updateSoon).toBe(true);
  });
});

/**
 * Several phones record work and sync at random moments, while requests and answers get lost. In the end the server has
 * every operation exactly once, and every phone shows what the server has.
 */
it('never loses or repeats an operation, whatever the connection does', async () => {
  const step = fc.record({
    phone: fc.nat(2),
    action: fc.constantFrom('inspect', 'move', 'deficiency', 'add', 'sync', 'sync', 'restart'),
    unit: fc.nat(3),
    faults: fc.array(fc.constantFrom<Fault>('none', 'none', 'before', 'after', 500), { maxLength: 4 }),
  });
  await fc.assert(
    fc.asyncProperty(fc.array(step, { minLength: 5, maxLength: 40 }), async (steps) => {
      const server = new FakeServer();
      const units = [0, 1, 2, 3].map((n) => server.addUnit(10 + n, `T${n}`));
      const phones = await Promise.all([phone(server), phone(server), phone(server)]);
      for (const { engine } of phones) await engine.sync();
      const made: string[][] = [[], [], []];
      for (const { phone: n, action, unit, faults } of steps) {
        const { store, engine } = phones[n]!;
        const unitId = units[unit]!;
        const draft: Record<string, Draft> = {
          inspect: inspect(unitId),
          move: { type: 'unit.update', payload: { unitId, changes: { room: newId() }, base: {} } },
          deficiency: {
            type: 'deficiency.record',
            payload: {
              deficiencyId: newId(),
              unitId,
              visitId: null,
              inspectionId: null,
              type: 'damaged',
              severity: 'low',
            },
          },
          add: { type: 'unit.create', payload: { unitId: newId(), siteId: uuid(1), type: 'co2' } },
        };
        if (draft[action]) made[n]!.push(...(await store.record([draft[action]])));
        else if (action === 'sync') {
          server.faults = [...faults];
          await engine.sync();
          server.faults = [];
        } else phones[n]!.engine = new SyncEngine(store, server.transport());
      }
      for (let round = 0; round < 2; round++)
        for (const { store, engine } of phones) {
          await store.retryRejected();
          expect((await engine.sync()).problem).toBeNull();
        }
      expect([...server.applied.keys()].sort()).toEqual(made.flat().sort());
      made.forEach((ids) => expect([...server.applied.keys()].filter((id) => ids.includes(id))).toEqual(ids));
      const truth = server.pull(null);
      for (const { store } of phones) {
        expect(await store.queue()).toEqual([]);
        const shown = await store.units();
        expect(shown.length).toBe(truth.units.length);
        for (const unit of truth.units) expect(shown.find((other) => other.id === unit.id)).toMatchObject(unit);
        for (const unitId of units)
          expect((await store.inspections(unitId)).map((i) => i.id).sort()).toEqual(
            truth.inspections
              .filter((i) => i.unitId === unitId)
              .map((i) => i.id)
              .sort(),
          );
      }
    }),
    { numRuns: 150 },
  );
}, 60_000);

describe('signature pictures', () => {
  it('are valid PNG files with the strokes drawn', () => {
    const png = signaturePng(
      [
        [
          { x: 10, y: 10 },
          { x: 60, y: 30 },
        ],
        [{ x: 5, y: 35 }],
      ],
      100,
      40,
    );
    expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const view = new DataView(png.buffer);
    expect([view.getUint32(16), view.getUint32(20)]).toEqual([100, 40]);
    const length = view.getUint32(33);
    const raw = inflateSync(png.subarray(41, 41 + length));
    expect(raw).toHaveLength(14 * 40);
    const black = (x: number, y: number) => (raw[y * 14 + 1 + (x >> 3)]! & (128 >> (x & 7))) === 0;
    expect([black(10, 10), black(35, 20), black(60, 30), black(5, 35), black(90, 5)]).toEqual([
      true,
      true,
      true,
      true,
      false,
    ]);
    expect(deflateSync(raw).length).toBeLessThan(400);
  });
  it('splits large pictures into blocks', () => {
    const png = signaturePng([], 1200, 600);
    const length = new DataView(png.buffer).getUint32(33);
    expect(inflateSync(png.subarray(41, 41 + length))).toHaveLength(151 * 600);
  });
  it('reads base64 with and without a data URL', () => {
    for (const text of ['hello', 'hell', 'hel', '']) {
      const encoded = Buffer.from(text).toString('base64');
      expect(Buffer.from(fromBase64(encoded)).toString()).toBe(text);
      expect(Buffer.from(fromBase64(`data:image/jpeg;base64,${encoded}`)).toString()).toBe(text);
    }
  });
});
