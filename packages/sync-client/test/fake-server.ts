import { randomUUID } from 'node:crypto';
import {
  DEFAULT_RULE_SET,
  parseOperation,
  type OperationResult,
  type PullResponse,
  type PushInput,
  type SyncDeficiency,
  type SyncInspectionSummary,
  type SyncUnit,
} from '@fip/core';
import type { Reply, Transport } from '../src/index';

export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const RULES = uuid(900);
export const SITE = uuid(1);
export const VISIT = uuid(2);

export type Fault = 'none' | 'before' | 'after' | number;
/** A server reduced to what the phone relies on: each operation ID counts once, and a pull answers what changed. */
export class FakeServer {
  version = 1;
  applied = new Map<string, { type: string; deviceId: string }>();
  units = new Map<string, SyncUnit & { v: number }>();
  inspections: (SyncInspectionSummary & { v: number })[] = [];
  deficiencies = new Map<string, SyncDeficiency & { v: number }>();
  files = new Map<string, Uint8Array>();
  registered = new Set<string>();
  visitStatus: 'scheduled' | 'in_progress' | 'submitted' = 'scheduled';
  minimumProtocol = 1;
  /** What happens to the next requests: lost on the way there, lost on the way back, or answered with a status. */
  faults: Fault[] = [];
  /** An operation type that makes the server fail. */
  poison = '';
  pushes = 0;

  addUnit(n: number, tagCode: string, extra: Partial<SyncUnit> = {}) {
    const unit: SyncUnit & { v: number } = {
      id: uuid(n),
      siteId: SITE,
      tagCode,
      type: 'dry_chemical',
      rating: '',
      size: '10 lb',
      manufacturer: '',
      serial: '',
      manufacturedOn: '2024-01-01',
      inServiceOn: '2024-01-01',
      building: 'Main',
      floor: '1',
      room: '',
      spot: '',
      status: 'in_service',
      lastDone: {},
      v: this.version++,
      ...extra,
    };
    this.units.set(unit.id, unit);
    return unit.id;
  }

  transport(): Transport {
    const faulty = async (answer: () => Reply): Promise<Reply> => {
      const fault = this.faults.shift() ?? 'none';
      if (fault === 'before') throw new TypeError('Network request failed');
      if (typeof fault === 'number') return { status: fault, body: {} };
      const reply = answer();
      if (fault === 'after') throw new TypeError('Network request failed');
      // Like real JSON, so nothing is shared by reference.
      return { status: reply.status, body: JSON.parse(JSON.stringify(reply.body)) };
    };
    return {
      request: (_method, path, body) => faulty(() => this.answer(path, body)),
      upload: async (url, _headers, bytes) => {
        const reply = await faulty(() => {
          this.files.set(url.split('/').pop()!, bytes);
          return { status: 200, body: {} };
        });
        return { ok: reply.status < 300, status: reply.status };
      },
    };
  }

  private answer(path: string, body: unknown): Reply {
    if (path === '/sync/push') return this.push(body as PushInput);
    if (path.startsWith('/sync/pull'))
      return { status: 200, body: this.pull(new URL(path, 'http://x').searchParams.get('cursor')) };
    if (path === '/files/presign') {
      const { fileId } = body as { fileId: string };
      if (this.registered.has(fileId)) return { status: 200, body: { status: 'uploaded' } };
      return { status: 200, body: { status: 'pending', url: `http://files/${fileId}`, headers: {} } };
    }
    const complete = /^\/files\/([^/]+)\/complete$/.exec(path);
    if (complete) {
      if (!this.files.has(complete[1]!)) return { status: 409, body: {} };
      this.registered.add(complete[1]!);
      return { status: 204, body: null };
    }
    return { status: 404, body: {} };
  }

  private push(input: PushInput): Reply {
    this.pushes++;
    const results: OperationResult[] = [];
    for (const envelope of input.operations) {
      // Like the real one: the operations before the failure are saved, but the answer about them is lost.
      if (envelope.type === this.poison) return { status: 500, body: {} };
      const parsed = parseOperation(envelope);
      const opId = envelope.opId;
      if (!parsed.ok) {
        results.push({ opId, status: 'rejected', code: 'invalid', reason: parsed.reason });
        continue;
      }
      if (this.applied.has(opId)) {
        results.push({ opId, status: 'already_applied' });
        continue;
      }
      const refusal = this.apply(parsed.op);
      if (refusal) results.push({ opId, status: 'rejected', ...refusal });
      else {
        this.applied.set(opId, { type: envelope.type, deviceId: input.deviceId });
        results.push({ opId, status: 'applied' });
      }
    }
    return { status: 200, body: { results, serverTime: new Date().toISOString() } };
  }

  private apply(
    op: Extract<ReturnType<typeof parseOperation>, { ok: true }>['op'],
  ): { code: 'tag_in_use' | 'not_found'; reason: string } | null {
    const v = this.version++;
    const taken = (tag: string | null) => tag !== null && [...this.units.values()].some((unit) => unit.tagCode === tag);
    if (op.type === 'unit.create') {
      if (taken(op.payload.tagCode)) return { code: 'tag_in_use', reason: 'This tag is on another unit' };
      const { unitId, photoIds: _photos, ...unit } = op.payload;
      this.units.set(unitId, { ...unit, id: unitId, status: 'in_service', lastDone: {}, v });
      return null;
    }
    if (op.type.startsWith('visit.')) {
      if (op.type === 'visit.submit') this.visitStatus = 'submitted';
      return null;
    }
    if (op.type === 'signature.capture') return null;
    const unit = 'unitId' in op.payload ? this.units.get(op.payload.unitId) : undefined;
    if (!unit) return { code: 'not_found', reason: 'This unit is not in your company' };
    if (op.type === 'inspection.record') {
      const passed = op.payload.items.every((item) => item.passed);
      this.inspections.push({
        id: op.payload.inspectionId,
        unitId: unit.id,
        siteId: unit.siteId,
        service: op.payload.service,
        passed,
        performedAt: op.deviceTime,
        technicianName: 'Tom',
        v,
      });
      this.units.set(unit.id, {
        ...unit,
        lastDone: { ...unit.lastDone, [op.payload.service]: op.deviceTime.slice(0, 10) },
        v,
      });
    } else if (op.type === 'deficiency.record')
      this.deficiencies.set(op.payload.deficiencyId, {
        id: op.payload.deficiencyId,
        unitId: unit.id,
        siteId: unit.siteId,
        type: op.payload.type,
        severity: op.payload.severity,
        note: op.payload.note,
        status: 'open',
        recordedAt: op.deviceTime,
        v,
      });
    else if (op.type === 'unit.update') this.units.set(unit.id, { ...unit, ...op.payload.changes, v });
    else if (op.type === 'unit.assign_tag') {
      if (taken(op.payload.tagCode)) return { code: 'tag_in_use', reason: 'This tag is on another unit' };
      this.units.set(unit.id, { ...unit, tagCode: op.payload.tagCode, v });
    }
    return null;
  }

  pull(cursor: string | null): PullResponse {
    const since = cursor ? Number(cursor) : 0;
    const strip = <T extends { v: number }>(rows: Iterable<T>) =>
      [...rows].filter((row) => row.v >= since).map(({ v: _v, ...row }) => row);
    return {
      cursor: String(this.version),
      serverTime: new Date().toISOString(),
      today: '2026-06-01',
      minimumProtocol: this.minimumProtocol,
      company: { name: 'Harbor Fire', timezone: 'America/New_York', defaultRuleSetId: RULES },
      user: { id: uuid(3), name: 'Tom', licenseNumber: 'FE-1' },
      reset: cursor === null,
      removedSiteIds: [],
      sites: since
        ? []
        : [
            {
              id: SITE,
              customerId: uuid(4),
              customerName: 'Pier Group',
              name: 'Pier 5',
              address: '1 Pier',
              lat: null,
              lng: null,
              accessNotes: '',
              hours: '',
              ruleSetId: null,
              contacts: [],
            },
          ],
      units: strip(this.units.values()) as SyncUnit[],
      visits: [
        {
          id: VISIT,
          siteId: SITE,
          scheduledOn: '2026-06-01',
          status: this.visitStatus,
          notes: '',
          checkedInAt: null,
          submittedAt: null,
          routeOrder: 0,
        },
      ],
      deficiencies: strip(this.deficiencies.values()) as SyncDeficiency[],
      inspections: strip(this.inspections) as SyncInspectionSummary[],
      ruleSets: since ? null : [{ id: RULES, version: 1, ...DEFAULT_RULE_SET }],
      priceItems: since ? null : [],
    };
  }
}
export const newId = () => randomUUID();
