import {
  computeDue,
  countsAsDone,
  dueStatus,
  localDate,
  maxDate,
  parseOperation,
  worstStatus,
  type DueStatus,
  type Operation,
  type OperationInput,
  type OperationType,
  type PullResponse,
  type RejectionCode,
  type Rules,
  type ServiceDue,
  type SyncDeficiency,
  type SyncInspectionSummary,
  type SyncPriceItem,
  type SyncRuleSet,
  type SyncSite,
  type SyncUnit,
  type SyncVisit,
} from '@fip/core';
import { migrate, type Database, type Sql } from './sql';

/** A signature taken on this phone. The server never sends these back. */
export interface LocalSignature {
  id: string;
  visitId: string;
  role: 'customer' | 'technician';
  signerName: string;
  signedAt: string;
}
interface Records {
  site: SyncSite;
  unit: SyncUnit;
  visit: SyncVisit;
  deficiency: SyncDeficiency;
  inspection: SyncInspectionSummary;
  ruleSet: SyncRuleSet;
  priceItem: SyncPriceItem;
  signature: LocalSignature;
}
type Kind = keyof Records;
export interface QueuedOperation {
  seq: number;
  opId: string;
  type: OperationType;
  deviceTime: string;
  payload: Record<string, unknown>;
  state: 'waiting' | 'rejected';
  attempts: number;
  code: RejectionCode | 'server_error' | null;
  reason: string | null;
}
export interface NewFile {
  id: string;
  kind: 'photo' | 'signature';
  contentType: 'image/jpeg' | 'image/png';
  bytes: Uint8Array;
}
export interface Account {
  company: PullResponse['company'];
  user: PullResponse['user'];
}
export interface UnitState extends SyncUnit {
  due: ServiceDue[];
  dueStatus: DueStatus;
  openDeficiencies: number;
}
export interface Clock {
  now(): Date;
  newId(): string;
}

const parse = <T>(rows: { data: string }[]): T[] => rows.map((row) => JSON.parse(row.data) as T);
const put = <K extends Kind>(tx: Sql, kind: K, value: Records[K]) => {
  const at = value as { siteId?: string; unitId?: string; visitId?: string; tagCode?: string | null };
  return tx.run(
    `INSERT INTO record (kind, id, site_id, unit_id, tag, data) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (kind, id) DO UPDATE SET site_id = excluded.site_id, unit_id = excluded.unit_id, tag = excluded.tag, data = excluded.data`,
    kind,
    value.id,
    kind === 'site' ? value.id : (at.siteId ?? null),
    at.unitId ?? null,
    at.tagCode ?? null,
    JSON.stringify(value),
  );
};
const get = async <K extends Kind>(tx: Sql, kind: K, id: string): Promise<Records[K] | null> =>
  parse<Records[K]>(await tx.all('SELECT data FROM record WHERE kind = ? AND id = ?', kind, id))[0] ?? null;
const change = async <K extends Kind>(
  tx: Sql,
  kind: K,
  id: string,
  next: (current: Records[K]) => Partial<Records[K]>,
) => {
  const current = await get(tx, kind, id);
  if (current) await put(tx, kind, { ...current, ...next(current) });
};

/**
 * What an operation changes on the phone, ahead of the server. Every step sets a value instead of adding to one, so
 * running the waiting operations again over fresh records from the server gives the same picture.
 */
type Appliers = {
  [T in OperationType]: (
    tx: Sql,
    payload: Extract<Operation, { type: T }>['payload'],
    at: string,
    zone: string,
  ) => Promise<void>;
};
const appliers: Appliers = {
  'visit.check_in': (tx, p, at) =>
    change(tx, 'visit', p.visitId, (v) => ({
      checkedInAt: v.checkedInAt && v.checkedInAt < at ? v.checkedInAt : at,
      status: v.status === 'submitted' ? v.status : ('in_progress' as const),
    })),
  'visit.check_out': async () => undefined,
  'visit.submit': (tx, p, at) =>
    change(tx, 'visit', p.visitId, (v) => ({ status: 'submitted' as const, submittedAt: v.submittedAt ?? at })),
  'inspection.record': async (tx, p, at, zone) => {
    const unit = await get(tx, 'unit', p.unitId);
    if (!unit) return;
    const passed = p.items.every((item) => item.passed);
    const { value: name } = (await tx.all<{ value: string }>(`SELECT value FROM meta WHERE key = 'userName'`))[0] ?? {
      value: '',
    };
    await put(tx, 'inspection', {
      id: p.inspectionId,
      unitId: p.unitId,
      siteId: unit.siteId,
      service: p.service,
      passed,
      performedAt: at,
      technicianName: name,
    });
    const day = localDate(at, zone);
    await put(tx, 'unit', {
      ...unit,
      status: unit.status === 'missing' ? 'in_service' : unit.status,
      lastDone: countsAsDone(p.service, passed)
        ? { ...unit.lastDone, [p.service]: maxDate(unit.lastDone[p.service], day)! }
        : unit.lastDone,
    });
  },
  'deficiency.record': async (tx, p, at) => {
    const unit = await get(tx, 'unit', p.unitId);
    if (!unit) return;
    await put(tx, 'deficiency', {
      id: p.deficiencyId,
      unitId: p.unitId,
      siteId: unit.siteId,
      type: p.type,
      severity: p.severity,
      note: p.note,
      status: 'open',
      recordedAt: at,
    });
  },
  'deficiency.fix': (tx, p) => change(tx, 'deficiency', p.deficiencyId, () => ({ status: 'fixed' as const })),
  'unit.create': async (tx, { unitId, photoIds: _photos, ...unit }) => {
    if (!(await get(tx, 'unit', unitId)))
      await put(tx, 'unit', { ...unit, id: unitId, status: 'in_service' as const, lastDone: {} });
  },
  'unit.update': (tx, p) => change(tx, 'unit', p.unitId, () => p.changes),
  'unit.assign_tag': (tx, p) => change(tx, 'unit', p.unitId, () => ({ tagCode: p.tagCode })),
  'unit.missing': async (tx, p, at, zone) => {
    await appliers['deficiency.record'](tx, { ...p, inspectionId: null, type: 'missing', severity: 'high' }, at, zone);
    await change(tx, 'unit', p.unitId, () => ({ status: 'missing' as const }));
  },
  'unit.swap': async (tx, p, at, zone) => {
    const old = await get(tx, 'unit', p.oldUnitId);
    if (!old) return;
    const place = { building: old.building, floor: old.floor, room: old.room, spot: old.spot };
    if (p.newUnit)
      await appliers['unit.create'](
        tx,
        { ...p.newUnit, ...place, siteId: old.siteId, unitId: p.newUnitId, photoIds: [] },
        at,
        zone,
      );
    else await change(tx, 'unit', p.newUnitId, () => ({ ...place, siteId: old.siteId, status: 'in_service' as const }));
    await change(tx, 'unit', old.id, () => ({ status: 'out_of_service' as const }));
    for (const open of parse<SyncDeficiency>(
      await tx.all(`SELECT data FROM record WHERE kind = 'deficiency' AND unit_id = ?`, old.id),
    ))
      await put(tx, 'deficiency', { ...open, status: 'fixed' as const });
  },
  'signature.capture': (tx, p, at) =>
    put(tx, 'signature', {
      id: p.signatureId,
      visitId: p.visitId,
      role: p.role,
      signerName: p.signerName,
      signedAt: at,
    }),
};
const apply = (tx: Sql, op: Operation, zone: string) =>
  (appliers[op.type] as (tx: Sql, p: unknown, at: string, zone: string) => Promise<void>)(
    tx,
    op.payload,
    op.deviceTime,
    zone,
  );

const OPERATION_COLUMNS = `seq, op_id AS opId, type, device_time AS deviceTime, payload, state, attempts, code, reason`;
const toOperation = (row: Omit<QueuedOperation, 'payload'> & { payload: string }): QueuedOperation => ({
  ...row,
  payload: JSON.parse(row.payload),
});

/**
 * Everything the technician sees and does, kept on the phone. An operation and its photos are saved in the same
 * transaction as the change on screen, and stay in the queue until the server has confirmed them.
 */
export class LocalStore {
  private readonly listeners = new Set<() => void>();
  private constructor(
    private readonly db: Database,
    private readonly clock: Clock,
  ) {}
  static async open(db: Database, clock: Clock): Promise<LocalStore> {
    await migrate(db);
    return new LocalStore(db, clock);
  }
  close = () => this.db.close();
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  private changed<T>(value: T): T {
    for (const listener of this.listeners) listener();
    return value;
  }

  /* Small values */

  private async meta(tx: Sql, key: string): Promise<string | null> {
    return (await tx.all<{ value: string }>('SELECT value FROM meta WHERE key = ?', key))[0]?.value ?? null;
  }
  private setMeta(tx: Sql, key: string, value: string | null) {
    return value === null
      ? tx.run('DELETE FROM meta WHERE key = ?', key)
      : tx.run(
          'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
          key,
          value,
        );
  }
  /** Made once per installation. The server uses it to see which phone sent what. */
  deviceId = () =>
    this.db.transaction(async (tx) => {
      const known = await this.meta(tx, 'deviceId');
      if (known) return known;
      const id = this.clock.newId();
      await this.setMeta(tx, 'deviceId', id);
      return id;
    });
  cursor = () => this.meta(this.db, 'cursor');
  lastSyncAt = () => this.meta(this.db, 'lastSyncAt');
  async account(): Promise<Account | null> {
    const text = await this.meta(this.db, 'account');
    return text ? (JSON.parse(text) as Account) : null;
  }
  private zone = async (tx: Sql) => {
    const text = await this.meta(tx, 'account');
    return text ? (JSON.parse(text) as Account).company.timezone : 'UTC';
  };
  today = async () => localDate(this.clock.now(), await this.zone(this.db));

  /* Recording work */

  /** Saves one or more operations together: either all of them are on the phone or none is. */
  record(operations: Draft[], files: NewFile[] = []): Promise<string[]> {
    const deviceTime = this.clock.now().toISOString();
    const parsed = operations.map(({ type, payload }) => {
      const result = parseOperation({ opId: this.clock.newId(), type, deviceTime, payload });
      if (!result.ok) throw new Error(result.reason);
      return result.op;
    });
    return this.db
      .transaction(async (tx) => {
        const zone = await this.zone(tx);
        for (const file of files)
          await tx.run(
            'INSERT INTO file (id, kind, content_type, bytes, created_at) VALUES (?, ?, ?, ?, ?)',
            file.id,
            file.kind,
            file.contentType,
            file.bytes,
            deviceTime,
          );
        for (const op of parsed) {
          await tx.run(
            'INSERT INTO operation (op_id, type, device_time, payload) VALUES (?, ?, ?, ?)',
            op.opId,
            op.type,
            op.deviceTime,
            JSON.stringify(op.payload),
          );
          await apply(tx, op, zone);
        }
        return parsed.map((op) => op.opId);
      })
      .then((ids) => this.changed(ids));
  }

  /* The queue */

  async queue(state?: QueuedOperation['state'], limit = 10_000): Promise<QueuedOperation[]> {
    const rows = await this.db.all<Parameters<typeof toOperation>[0]>(
      `SELECT ${OPERATION_COLUMNS} FROM operation ${state ? 'WHERE state = ?' : ''} ORDER BY seq LIMIT ${limit}`,
      ...(state ? [state] : []),
    );
    return rows.map(toOperation);
  }
  async markApplied(opIds: string[]): Promise<void> {
    await this.db.transaction(async (tx) => {
      for (const id of opIds) await tx.run('DELETE FROM operation WHERE op_id = ?', id);
    });
    this.changed(undefined);
  }
  /**
   * Keeps a refused operation, with the reason, until the technician decides. The picture on the phone may now show
   * something the server never accepted, so the next pull replaces all of it.
   */
  async markRejected(opId: string, code: NonNullable<QueuedOperation['code']>, reason: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.run(`UPDATE operation SET state = 'rejected', code = ?, reason = ? WHERE op_id = ?`, code, reason, opId);
      await this.setMeta(tx, 'cursor', null);
    });
    this.changed(undefined);
  }
  async countAttempt(opId: string): Promise<number> {
    await this.db.run('UPDATE operation SET attempts = attempts + 1 WHERE op_id = ?', opId);
    return (
      (await this.db.all<{ attempts: number }>('SELECT attempts FROM operation WHERE op_id = ?', opId))[0]?.attempts ??
      0
    );
  }
  /** Puts refused operations back in line in their old order. `tagCode` replaces a tag that turned out to be taken. */
  async retryRejected(fix?: { opId: string; tagCode: string | null }): Promise<void> {
    await this.db.transaction(async (tx) => {
      if (fix) {
        const [row] = await tx.all<Parameters<typeof toOperation>[0]>(
          `SELECT ${OPERATION_COLUMNS} FROM operation WHERE op_id = ?`,
          fix.opId,
        );
        if (row) {
          const { type, payload } = toOperation(row);
          const next =
            type === 'unit.swap'
              ? { ...payload, newUnit: { ...(payload.newUnit as object), tagCode: fix.tagCode } }
              : { ...payload, tagCode: fix.tagCode };
          await tx.run('UPDATE operation SET payload = ? WHERE op_id = ?', JSON.stringify(next), fix.opId);
        }
      }
      await tx.run(
        `UPDATE operation SET state = 'waiting', attempts = 0, code = NULL, reason = NULL WHERE state = 'rejected'`,
      );
      await this.replay(tx);
    });
    this.changed(undefined);
  }
  /** Only ever called after the technician confirmed it: this deletes work the server does not have. */
  async discard(opId: string): Promise<void> {
    await this.db.run(`DELETE FROM operation WHERE op_id = ? AND state = 'rejected'`, opId);
    this.changed(undefined);
  }

  /* Photos and signatures */

  files = () =>
    this.db.all<{
      id: string;
      kind: NewFile['kind'];
      contentType: NewFile['contentType'];
      size: number;
      attempts: number;
      reason: string | null;
    }>(
      'SELECT id, kind, content_type AS contentType, length(bytes) AS size, attempts, reason FROM file ORDER BY attempts, created_at, id',
    );
  fileBytes = async (id: string): Promise<Uint8Array | null> =>
    (await this.db.all<{ bytes: Uint8Array }>('SELECT bytes FROM file WHERE id = ?', id))[0]?.bytes ?? null;
  async fileSent(id: string): Promise<void> {
    await this.db.run('DELETE FROM file WHERE id = ?', id);
    this.changed(undefined);
  }
  fileFailed = (id: string, reason: string) =>
    this.db.run('UPDATE file SET attempts = attempts + 1, reason = ? WHERE id = ?', reason, id);

  /* Pulling */

  private async replay(tx: Sql) {
    const zone = await this.zone(tx);
    for (const row of await tx.all<Parameters<typeof toOperation>[0]>(
      `SELECT ${OPERATION_COLUMNS} FROM operation WHERE state = 'waiting' ORDER BY seq`,
    )) {
      const { opId, type, deviceTime, payload } = toOperation(row);
      const parsed = parseOperation({ opId, type, deviceTime, payload });
      if (parsed.ok) await apply(tx, parsed.op, zone);
    }
  }
  /** Takes over the server's records and puts the work that is still waiting on top. */
  async merge(pull: PullResponse): Promise<void> {
    await this.db.transaction(async (tx) => {
      if (pull.reset) await tx.run(`DELETE FROM record WHERE kind <> 'signature'`);
      for (const siteId of pull.removedSiteIds) await tx.run('DELETE FROM record WHERE site_id = ?', siteId);
      const replace = async <K extends Kind>(kind: K, values: Records[K][] | null) => {
        if (!values) return;
        await tx.run('DELETE FROM record WHERE kind = ?', kind);
        for (const value of values) await put(tx, kind, value);
      };
      await this.setMeta(tx, 'account', JSON.stringify({ company: pull.company, user: pull.user } satisfies Account));
      await this.setMeta(tx, 'userName', pull.user.name);
      for (const value of pull.sites) await put(tx, 'site', value);
      for (const value of pull.units) await put(tx, 'unit', value);
      for (const value of pull.deficiencies) await put(tx, 'deficiency', value);
      for (const value of pull.inspections) await put(tx, 'inspection', value);
      await replace('visit', pull.visits);
      await replace('ruleSet', pull.ruleSets);
      await replace('priceItem', pull.priceItems);
      await this.replay(tx);
      // A signature is only needed until its visit has left the phone.
      const visits = new Set(pull.visits.map((visit) => visit.id));
      for (const s of parse<LocalSignature>(await tx.all(`SELECT data FROM record WHERE kind = 'signature'`)))
        if (!visits.has(s.visitId)) await tx.run(`DELETE FROM record WHERE kind = 'signature' AND id = ?`, s.id);
      await this.setMeta(tx, 'cursor', pull.cursor);
      await this.setMeta(tx, 'lastSyncAt', this.clock.now().toISOString());
    });
    this.changed(undefined);
  }
  /** Signing out removes the company's records. Work that was not sent stays, and is sent after the next sign-in. */
  async forgetRecords(): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.run('DELETE FROM record');
      await this.setMeta(tx, 'cursor', null);
    });
    this.changed(undefined);
  }

  /* Reading */

  private list = async <K extends Kind>(kind: K, where = '', ...params: string[]): Promise<Records[K][]> =>
    parse<Records[K]>(await this.db.all(`SELECT data FROM record WHERE kind = '${kind}' ${where}`, ...params));

  visits = async (): Promise<SyncVisit[]> =>
    (await this.list('visit')).sort(
      (a, b) => a.scheduledOn.localeCompare(b.scheduledOn) || a.routeOrder - b.routeOrder,
    );
  visit = (id: string) => get(this.db, 'visit', id);
  sites = async () => new Map((await this.list('site')).map((site) => [site.id, site]));
  site = (id: string) => get(this.db, 'site', id);
  signatures = (visitId: string) => this.list('signature').then((all) => all.filter((s) => s.visitId === visitId));
  priceItems = async () => (await this.list('priceItem')).sort((a, b) => a.name.localeCompare(b.name));
  deficiencies = async (unitId: string) =>
    (await this.list('deficiency', 'AND unit_id = ?', unitId))
      .filter((d) => d.status !== 'fixed')
      .sort((a, b) => b.recordedAt.localeCompare(a.recordedAt));
  inspections = async (unitId: string) =>
    (await this.list('inspection', 'AND unit_id = ?', unitId)).sort((a, b) =>
      b.performedAt.localeCompare(a.performedAt),
    );

  inspectionsAt = (siteId: string) => this.list('inspection', 'AND site_id = ?', siteId);

  /** Due dates worked out on the phone, with the same rules and the same code as on the server. */
  private async withDue(units: SyncUnit[]): Promise<UnitState[]> {
    const [account, sites, ruleSets, open, today] = await Promise.all([
      this.account(),
      this.sites(),
      this.list('ruleSet').then((sets) => new Map(sets.map((set) => [set.id, set.rules]))),
      this.db.all<{ unit_id: string; n: number }>(
        `SELECT unit_id, count(*) AS n FROM record WHERE kind = 'deficiency' AND json_extract(data, '$.status') <> 'fixed' GROUP BY unit_id`,
      ),
      this.today(),
    ]);
    const counts = new Map(open.map((row) => [row.unit_id, row.n]));
    return units.map((unit) => {
      const rules: Rules =
        ruleSets.get(sites.get(unit.siteId)?.ruleSetId ?? account?.company.defaultRuleSetId ?? '') ?? {};
      const due = unit.status === 'in_service' ? computeDue(unit, rules, unit.lastDone) : [];
      return { ...unit, due, dueStatus: worstStatus(due, today), openDeficiencies: counts.get(unit.id) ?? 0 };
    });
  }
  async units(siteId?: string): Promise<UnitState[]> {
    const units = await this.withDue(await (siteId ? this.list('unit', 'AND site_id = ?', siteId) : this.list('unit')));
    const by = (u: SyncUnit) => [u.building, u.floor, u.room, u.spot, u.tagCode ?? ''].join('\u0001');
    return units
      .filter((unit) => unit.status !== 'removed')
      .sort((a, b) => by(a).localeCompare(by(b), 'en', { numeric: true }));
  }
  async unit(id: string): Promise<UnitState | null> {
    const unit = await get(this.db, 'unit', id);
    return unit && (await this.withDue([unit]))[0]!;
  }
  unitByTag = async (code: string) => (await this.list('unit', 'AND tag = ?', code.trim()))[0] ?? null;

  /** IDs of records on this phone that the server has not confirmed. */
  async unsentIds(): Promise<Set<string>> {
    const ids = new Set<string>();
    for (const { payload } of await this.queue())
      for (const key of ['inspectionId', 'deficiencyId', 'unitId', 'visitId', 'signatureId', 'newUnitId'])
        if (typeof payload[key] === 'string') ids.add(payload[key]);
    return ids;
  }
  async summary() {
    const [counts, queue, [files]] = await Promise.all([
      this.db.all<{ kind: Kind; n: number }>('SELECT kind, count(*) AS n FROM record GROUP BY kind'),
      this.db.all<{ state: QueuedOperation['state']; n: number }>(
        'SELECT state, count(*) AS n FROM operation GROUP BY state',
      ),
      this.db.all<{ n: number; bytes: number }>(
        'SELECT count(*) AS n, coalesce(sum(length(bytes)), 0) AS bytes FROM file',
      ),
    ]);
    const of = (kind: Kind) => counts.find((row) => row.kind === kind)?.n ?? 0;
    const inState = (state: QueuedOperation['state']) => queue.find((row) => row.state === state)?.n ?? 0;
    return {
      sites: of('site'),
      units: of('unit'),
      visits: of('visit'),
      waiting: inState('waiting'),
      rejected: inState('rejected'),
      files: files!.n,
      fileBytes: files!.bytes,
      lastSyncAt: await this.lastSyncAt(),
    };
  }
}
export type Draft = { [T in OperationType]: { type: T; payload: OperationInput<T> } }[OperationType];
export type Summary = Awaited<ReturnType<LocalStore['summary']>>;
/** The services a unit is due for now or soon, most urgent first. */
export const servicesDue = (unit: UnitState, today: string): ServiceDue[] =>
  unit.due
    .filter((due) => dueStatus(due, today) !== 'current')
    .sort((a, b) => (a.dueOn ?? '').localeCompare(b.dueOn ?? ''));
