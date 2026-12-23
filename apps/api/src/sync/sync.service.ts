import { Inject, Injectable } from '@nestjs/common';
import {
  addDays,
  CLOCK_SKEW_MINUTES,
  localDate,
  parseOperation,
  SYNC_PROTOCOL,
  type Operation,
  type OperationPayload,
  type OperationResult,
  type OperationType,
  type PullResponse,
  type PushInput,
  type PushResponse,
  type RejectionCode,
} from '@fip/core';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { StaffAuth } from '../common/auth';
import { audit } from '../common/audit';
import { Problem } from '../common/errors';
import { Db, isUniqueViolation, one, type Tx } from '../db/db';
import {
  appUser,
  company,
  customer,
  deficiency,
  device,
  inspection,
  priceItem,
  quoteLine,
  reviewFlag,
  ruleSet,
  signature,
  site,
  siteContact,
  syncOperation,
  unit,
  visit,
  workOrder,
} from '../db/schema';
import { FileService } from '../files/file.service';
import {
  addEvent,
  assignTag,
  changeUnitFields,
  createUnit,
  recalculate,
  TagInUse,
  type UnitRow,
} from '../register/units';
import { ReportService } from '../reports/report.service';

class Rejected extends Error {
  constructor(
    readonly code: RejectionCode,
    message: string,
  ) {
    super(message);
  }
}
type Handlers = { [T in OperationType]: (context: Context, payload: OperationPayload<T>) => Promise<void> };
/** What every operation of one push needs, read once. */
interface Batch {
  timezone: string;
  licenseNumber: string;
  visits: Set<string>;
  /** Operations that an earlier try of this push already applied. */
  applied: Set<string>;
}
interface Context extends Batch {
  tx: Tx;
  auth: StaffAuth;
  at: Date;
  after: (() => Promise<void>)[];
}
interface Cursor {
  /** The database it belongs to. */
  o: string;
  /** Every row written by a transaction before this one has been sent. */
  x: string;
  /** Sites the device already holds. */
  s: string[];
}
const packId = (id: string) => Buffer.from(id.replaceAll('-', ''), 'hex').toString('base64url');
const unpackId = (packed: string) =>
  Buffer.from(packed, 'base64url')
    .toString('hex')
    .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
const encodeCursor = (cursor: Cursor) => `${cursor.o}.${cursor.x}.${cursor.s.map(packId).join('')}`;
function decodeCursor(text: string): Cursor | null {
  const match = /^([0-9a-f]{8})\.(\d{1,20})\.((?:[\w-]{22})*)$/.exec(text);
  return match ? { o: match[1]!, x: match[2]!, s: (match[3]!.match(/.{22}/g) ?? []).map(unpackId) } : null;
}

@Injectable()
export class SyncService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(FileService) private readonly files: FileService,
    @Inject(ReportService) private readonly reports: ReportService,
  ) {}

  /**
   * Applies a batch in order. Each operation has its own transaction, which also inserts its ID, so it is applied
   * exactly once however often the phone sends it. A rejected one leaves nothing behind and can be sent again later.
   */
  async push(auth: StaffAuth, input: PushInput): Promise<PushResponse> {
    if (input.protocol < SYNC_PROTOCOL - 1)
      throw new Problem(426, 'update_required', 'Update the app to sync. Your work stays on this phone.');
    const skewMinutes = Math.round((Date.parse(input.sentAt) - Date.now()) / 60_000);
    const results: OperationResult[] = [];
    const after: Context['after'] = [];
    const touched = new Set<string>();
    let applied = 0;
    let fault: unknown;
    const batch: Batch = await this.db.tenant(auth.companyId, async (tx) => ({
      ...one(
        await tx
          .select({ timezone: company.timezone, licenseNumber: appUser.licenseNumber })
          .from(appUser)
          .innerJoin(company, eq(company.id, appUser.companyId))
          .where(eq(appUser.id, auth.id)),
      ),
      visits: new Set<string>(),
      applied: new Set(
        (
          await tx
            .select({ opId: syncOperation.opId })
            .from(syncOperation)
            .where(
              inArray(
                syncOperation.opId,
                input.operations.map((op) => op.opId),
              ),
            )
        ).map((row) => row.opId),
      ),
    }));
    for (const envelope of input.operations) {
      const parsed = parseOperation(envelope);
      if (!parsed.ok) {
        results.push({ opId: envelope.opId, status: 'rejected', code: 'invalid', reason: parsed.reason });
        continue;
      }
      let result: OperationResult;
      try {
        result = await this.applyOnce(auth, input.deviceId, parsed.op, skewMinutes, batch, after);
      } catch (error) {
        // Something broke here on the server. What came before stays applied, so finish that properly first.
        fault = error;
        break;
      }
      if (result.status === 'applied') applied += 1;
      results.push(result);
      const { unitId, oldUnitId, newUnitId } = parsed.op.payload as Record<string, unknown>;
      for (const id of [unitId, oldUnitId, newUnitId]) if (typeof id === 'string') touched.add(id);
    }
    // Status and due dates once for the whole batch, also for operations that were applied by an earlier try: that one
    // may have stopped before it got here. This commit also makes the ones above safe on disk.
    await this.db.tenant(auth.companyId, async (tx) => {
      await recalculate(tx, auth.companyId, [...touched]);
      await this.touchDevice(tx, auth, input.deviceId, { lastPushAt: new Date() }, applied);
    });
    for (const work of after) await work();
    if (fault) throw fault;
    return { results, serverTime: new Date().toISOString() };
  }

  private async touchDevice(
    tx: Tx,
    auth: StaffAuth,
    id: string,
    seen: { lastPushAt?: Date; lastPullAt?: Date },
    operations = 0,
  ) {
    await tx
      .insert(device)
      .values({ id, companyId: auth.companyId, userId: auth.id, operations, ...seen })
      .onConflictDoUpdate({
        target: device.id,
        set: { userId: auth.id, ...seen, operations: sql`${device.operations} + ${operations}`, updatedAt: new Date() },
      });
  }

  private async applyOnce(
    auth: StaffAuth,
    deviceId: string,
    op: Operation,
    skewMinutes: number,
    batch: Batch,
    after: Context['after'],
  ): Promise<OperationResult> {
    if (batch.applied.has(op.opId)) return { opId: op.opId, status: 'already_applied' };
    const work = async (tx: Tx) => {
      const claimed = await tx
        .insert(syncOperation)
        .values({
          companyId: auth.companyId,
          opId: op.opId,
          deviceId,
          userId: auth.id,
          type: op.type,
          deviceTime: new Date(op.deviceTime),
          payload: op.payload,
        })
        .onConflictDoNothing()
        .returning({ opId: syncOperation.opId });
      if (claimed.length === 0) return 'already_applied' as const;
      const context: Context = { ...batch, tx, auth, at: new Date(op.deviceTime), after };
      await (this.handlers[op.type] as (c: Context, p: unknown) => Promise<void>)(context, op.payload);
      if (Math.abs(skewMinutes) > CLOCK_SKEW_MINUTES && op.type === 'visit.submit')
        await this.flag(context, 'clock_wrong', {
          visitId: (op.payload as { visitId: string }).visitId,
          detail: `The clock on ${auth.name}'s phone was ${Math.abs(skewMinutes)} minutes ${skewMinutes > 0 ? 'ahead' : 'behind'}. Check the times on this visit.`,
        });
      return 'applied' as const;
    };
    try {
      return { opId: op.opId, status: await this.db.tenant(auth.companyId, work, { later: true }) };
    } catch (error) {
      if (error instanceof Rejected)
        return { opId: op.opId, status: 'rejected', code: error.code, reason: error.message };
      if (error instanceof TagInUse)
        return { opId: op.opId, status: 'rejected', code: 'tag_in_use', reason: error.message };
      if (error instanceof Problem)
        return {
          opId: op.opId,
          status: 'rejected',
          code: error.status === 404 ? 'not_found' : 'conflict',
          reason: error.message,
        };
      if (isUniqueViolation(error))
        return { opId: op.opId, status: 'rejected', code: 'conflict', reason: 'A record with this ID already exists' };
      throw error;
    }
  }

  private async flag(
    { tx, auth }: Context,
    kind: (typeof reviewFlag.$inferInsert)['kind'],
    values: { unitId?: string; visitId?: string | null; detail: string },
  ) {
    await tx.insert(reviewFlag).values({ companyId: auth.companyId, kind, ...values });
  }
  private async unit(tx: Tx, id: string): Promise<UnitRow> {
    const [row] = await tx.select().from(unit).where(eq(unit.id, id)).for('update');
    if (!row) throw new Rejected('not_found', 'This unit is not in your company');
    return row;
  }
  /** Visits are never deleted, so one look per push is enough. */
  private async knownVisit({ tx, visits }: Context, id: string) {
    if (visits.has(id)) return;
    const [row] = await tx.select({ id: visit.id }).from(visit).where(eq(visit.id, id));
    if (!row) throw new Rejected('not_found', 'This visit is not in your company');
    visits.add(id);
  }
  private async visit(tx: Tx, id: string) {
    const [row] = await tx.select().from(visit).where(eq(visit.id, id)).for('update');
    if (!row) throw new Rejected('not_found', 'This visit is not in your company');
    return row;
  }

  private readonly handlers: Handlers = {
    'visit.check_in': async ({ tx, at }, p) => {
      const row = await this.visit(tx, p.visitId);
      if (row.checkedInAt && row.checkedInAt <= at) return;
      await tx
        .update(visit)
        .set({
          checkedInAt: at,
          checkInLat: p.lat,
          checkInLng: p.lng,
          status: row.status === 'submitted' ? 'submitted' : 'in_progress',
          updatedAt: new Date(),
        })
        .where(eq(visit.id, p.visitId));
    },
    'visit.check_out': async ({ tx, at }, p) => {
      await this.visit(tx, p.visitId);
      await tx.update(visit).set({ checkedOutAt: at, updatedAt: new Date() }).where(eq(visit.id, p.visitId));
    },
    'visit.submit': async ({ tx, auth, at, after }, p) => {
      const row = await this.visit(tx, p.visitId);
      if (row.status === 'submitted') return;
      // The office may have cancelled while the technician was offline. The work was done, so the visit counts.
      await tx
        .update(visit)
        .set({
          status: 'submitted',
          submittedAt: at,
          submittedById: auth.id,
          checkedOutAt: row.checkedOutAt ?? at,
          updatedAt: new Date(),
        })
        .where(eq(visit.id, p.visitId));
      // Approved work counts as done only when its deficiency was fixed. The rest goes back to be scheduled again.
      await tx.execute(sql`
        update work_order w set updated_at = now(),
          status = case when d.id is null or d.status = 'fixed' then 'done' else 'to_schedule' end,
          visit_id = case when d.id is null or d.status = 'fixed' then w.visit_id end
        from quote_line l left join deficiency d on d.id = l.deficiency_id
        where l.id = w.quote_line_id and w.visit_id = ${p.visitId} and w.status = 'scheduled'`);
      await audit(tx, auth, 'visit.submitted', { type: 'visit', id: p.visitId });
      after.push(() => this.reports.request(auth.companyId, p.visitId));
    },
    'inspection.record': async (context, p) => {
      const { tx, auth, at, timezone, licenseNumber } = context;
      const target = await this.unit(tx, p.unitId);
      if (p.visitId) await this.knownVisit(context, p.visitId);
      const day = localDate(at, timezone);
      const [other] = await tx
        .select({ name: inspection.technicianName })
        .from(inspection)
        .where(
          and(
            eq(inspection.unitId, p.unitId),
            eq(inspection.service, p.service),
            sql`${inspection.technicianId} <> ${auth.id}`,
            sql`${inspection.correctsId} is null`,
            sql`(${inspection.performedAt} at time zone ${timezone})::date = ${day}::date`,
          ),
        )
        .limit(1);
      const passed = p.items.every((item) => item.passed);
      await tx.insert(inspection).values({
        id: p.inspectionId,
        companyId: auth.companyId,
        unitId: p.unitId,
        visitId: p.visitId,
        technicianId: auth.id,
        technicianName: auth.name,
        licenseNumber,
        service: p.service,
        passed,
        items: p.items,
        note: p.note,
        performedAt: at,
      });
      if (other)
        await this.flag(context, 'double_inspection', {
          unitId: p.unitId,
          visitId: p.visitId,
          detail: `${other.name} and ${auth.name} both recorded the same service on ${target.tagCode ?? 'a unit without a tag'} on ${day}. Both records are kept.`,
        });
      await addEvent(tx, auth, p.unitId, 'inspected', at, passed ? 'Passed' : 'Failed', {
        inspectionId: p.inspectionId,
        service: p.service,
      });
    },
    'deficiency.record': async (context, p) => {
      await this.unit(context.tx, p.unitId);
      await this.recordDeficiency(context, { ...p, id: p.deficiencyId });
    },
    'deficiency.fix': async ({ tx, auth, at }, p) => {
      const [row] = await tx.select().from(deficiency).where(eq(deficiency.id, p.deficiencyId)).for('update');
      if (!row) throw new Rejected('not_found', 'This deficiency is not in your company');
      if (row.status === 'fixed') return;
      await tx
        .update(deficiency)
        .set({
          status: 'fixed',
          fixedAt: at,
          fixedBy: auth.name,
          fixNote: p.note,
          parts: p.parts,
          updatedAt: new Date(),
        })
        .where(eq(deficiency.id, row.id));
      await this.finishWork(tx, [row.id]);
      await addEvent(tx, auth, row.unitId, 'deficiency_fixed', at, p.note, { deficiencyId: row.id, parts: p.parts });
    },
    'unit.create': async ({ tx, auth, at }, { unitId, ...p }) => {
      const [target] = await tx.select({ id: site.id }).from(site).where(eq(site.id, p.siteId));
      if (!target) throw new Rejected('not_found', 'This site is not in your company');
      await this.files.expect(tx, auth.companyId, p.photoIds, 'photo');
      await createUnit(tx, auth, { ...p, id: unitId, inServiceOn: p.inServiceOn }, at);
      await audit(tx, auth, 'unit.created', { type: 'unit', id: unitId, after: p });
    },
    'unit.update': async ({ tx, auth, at }, p) => {
      await this.unit(tx, p.unitId);
      if (!(await changeUnitFields(tx, auth, p.unitId, p.changes, at, p.base))) return;
      await audit(tx, auth, 'unit.updated', { type: 'unit', id: p.unitId, before: p.base, after: p.changes });
    },
    'unit.assign_tag': async ({ tx, auth, at }, p) => {
      await this.unit(tx, p.unitId);
      await assignTag(tx, auth, p.unitId, p.tagCode, at);
      await audit(tx, auth, 'unit.tag_changed', { type: 'unit', id: p.unitId, after: { tagCode: p.tagCode } });
    },
    'unit.missing': async (context, p) => {
      const { tx, auth, at } = context;
      await this.unit(tx, p.unitId);
      await this.recordDeficiency(context, {
        id: p.deficiencyId,
        unitId: p.unitId,
        visitId: p.visitId,
        inspectionId: null,
        type: 'missing',
        severity: 'high',
        note: p.note,
        photoIds: p.photoIds,
      });
      await addEvent(tx, auth, p.unitId, 'marked_missing', at, p.note);
    },
    'unit.swap': async ({ tx, auth, at }, p) => {
      const old = await this.unit(tx, p.oldUnitId);
      const place = { building: old.building, floor: old.floor, room: old.room, spot: old.spot };
      if (p.newUnit) await createUnit(tx, auth, { ...p.newUnit, ...place, id: p.newUnitId, siteId: old.siteId }, at);
      else {
        const spare = await this.unit(tx, p.newUnitId);
        if (spare.status === 'removed') throw new Rejected('conflict', 'That unit was removed from service for good');
        await tx.update(unit).set({ siteId: old.siteId }).where(eq(unit.id, spare.id));
        await changeUnitFields(tx, auth, spare.id, place, at);
        await addEvent(tx, auth, spare.id, 'put_in_service', at, `Replaces ${old.tagCode ?? 'a unit without a tag'}`, {
          replaces: old.id,
        });
      }
      await addEvent(tx, auth, old.id, 'taken_out', at, 'Swapped for another unit', { replacedBy: p.newUnitId });
      // The place is protected again, so what was wrong with the old unit no longer needs a quote.
      const closed = await tx
        .update(deficiency)
        .set({ status: 'fixed', fixedAt: at, fixedBy: auth.name, fixNote: 'Unit replaced', updatedAt: new Date() })
        .where(and(eq(deficiency.unitId, old.id), sql`${deficiency.status} <> 'fixed'`))
        .returning({ id: deficiency.id });
      await this.finishWork(
        tx,
        closed.map((row) => row.id),
      );
      await audit(tx, auth, 'unit.swapped', { type: 'unit', id: old.id, after: { replacedBy: p.newUnitId } });
    },
    'signature.capture': async (context, p) => {
      const { tx, auth, at, licenseNumber } = context;
      await this.knownVisit(context, p.visitId);
      await this.files.expect(tx, auth.companyId, [p.fileId], 'signature');
      await tx.insert(signature).values({
        id: p.signatureId,
        companyId: auth.companyId,
        visitId: p.visitId,
        role: p.role,
        signerName: p.signerName,
        licenseNumber: p.role === 'technician' ? licenseNumber : '',
        fileId: p.fileId,
        signedAt: at,
      });
    },
  };

  /** Closes the approved work that was waiting for these deficiencies. */
  private async finishWork(tx: Tx, deficiencyIds: string[]) {
    if (deficiencyIds.length === 0) return;
    const lines = tx.select({ id: quoteLine.id }).from(quoteLine).where(inArray(quoteLine.deficiencyId, deficiencyIds));
    await tx
      .update(workOrder)
      .set({ status: 'done', updatedAt: new Date() })
      .where(inArray(workOrder.quoteLineId, lines));
  }

  private async recordDeficiency(
    context: Context,
    d: {
      id: string;
      unitId: string;
      visitId: string | null;
      inspectionId: string | null;
      type: (typeof deficiency.$inferInsert)['type'];
      severity: (typeof deficiency.$inferInsert)['severity'];
      note: string;
      photoIds: string[];
    },
  ) {
    const { tx, auth, at } = context;
    if (d.visitId) await this.knownVisit(context, d.visitId);
    await this.files.expect(tx, auth.companyId, d.photoIds, 'photo');
    await tx.insert(deficiency).values({ ...d, companyId: auth.companyId, recordedAt: at, recordedBy: auth.name });
    await addEvent(tx, auth, d.unitId, 'deficiency_recorded', at, d.note, { deficiencyId: d.id, type: d.type });
  }

  /**
   * Sends what changed on the technician's sites since the cursor, plus whole sites the device does not hold yet.
   *
   * The cursor is the oldest transaction still running when the snapshot was taken. A row written by a slower
   * transaction that commits later is therefore sent next time instead of being skipped. Rows near the edge may be sent
   * twice, which is harmless.
   *
   * After a restore from a backup everything is sent again, because the phone may hold what the backup does not. The
   * restored rows keep the transaction numbers of the old database, which can lie ahead of the new one's.
   */
  async pull(auth: StaffAuth, deviceId: string, cursorText: string | undefined): Promise<PullResponse> {
    const origin = await this.db.origin();
    const answer = await this.db.tenant(
      auth.companyId,
      async (tx): Promise<PullResponse> => {
        const { edge, next } = one(
          (
            await tx.execute<{ edge: string; next: string }>(
              sql`select pg_snapshot_xmin(s)::text as edge, pg_snapshot_xmax(s)::text as next from pg_current_snapshot() s`,
            )
          ).rows,
        );
        const given = cursorText ? decodeCursor(cursorText) : null;
        const cursor = given?.o === origin && BigInt(given.x) <= BigInt(edge) ? given : null;
        const tenant = one(await tx.select().from(company).where(eq(company.id, auth.companyId)));
        const user = one(await tx.select().from(appUser).where(eq(appUser.id, auth.id)));
        const day = localDate(new Date(), tenant.timezone);

        const visits = await tx
          .select()
          .from(visit)
          .where(
            and(
              eq(visit.technicianId, auth.id),
              sql`${visit.scheduledOn} <= ${addDays(day, 7)}::date`,
              sql`(${visit.status} in ('scheduled', 'in_progress') or (${visit.status} = 'submitted' and ${visit.submittedAt} > now() - interval '1 day'))`,
            ),
          )
          .orderBy(visit.scheduledOn, visit.routeOrder)
          .limit(500);
        const scope = [...new Set(visits.map((v) => v.siteId))];
        const held = new Set(cursor?.s);
        const fresh = scope.filter((id) => !held.has(id));
        const kept = scope.filter((id) => held.has(id));
        const since = cursor?.x ?? '0';
        const recent = (xid: unknown) => sql`(${xid} >= ${since}::text::xid8 and ${xid} < ${next}::text::xid8)`;
        const isRecent = ({ syncXid }: { syncXid: string }) =>
          BigInt(syncXid) >= BigInt(since) && BigInt(syncXid) < BigInt(next);
        /** A row is sent when its site is new to the device, or when it changed since the cursor. */
        const changed = (siteId: unknown, xid: unknown) => sql`(
          ${siteId} = any(${sql.param(fresh)}::uuid[]) or (${siteId} = any(${sql.param(kept)}::uuid[]) and ${recent(xid)}))`;

        const sites = await tx
          .select({ site, customerName: customer.name, customerRules: customer.ruleSetId })
          .from(site)
          .innerJoin(customer, eq(customer.id, site.customerId))
          .where(changed(site.id, site.syncXid));
        const contacts = sites.length
          ? await tx
              .select()
              .from(siteContact)
              .where(
                inArray(
                  siteContact.siteId,
                  sites.map((s) => s.site.id),
                ),
              )
          : [];
        const units = await tx.select().from(unit).where(changed(unit.siteId, unit.syncXid));
        const deficiencies = await tx
          .select({ deficiency, siteId: unit.siteId })
          .from(deficiency)
          .innerJoin(unit, eq(unit.id, deficiency.unitId))
          .where(
            and(
              changed(unit.siteId, deficiency.syncXid),
              sql`(${deficiency.status} <> 'fixed' or ${recent(deficiency.syncXid)} and ${since} <> '0')`,
            ),
          );
        const inspections = await tx.execute<{
          id: string;
          unit_id: string;
          site_id: string;
          service: string;
          passed: boolean;
          performed_at: string | Date;
          technician_name: string;
        }>(sql`
          select x.* from unit u cross join lateral (
            select i.id, i.unit_id, u.site_id, i.service, i.passed, i.performed_at, i.technician_name from inspection i
            where i.unit_id = u.id and not exists (select 1 from inspection c where c.corrects_id = i.id)
              and (u.site_id = any(${sql.param(fresh)}::uuid[]) or ${recent(sql`i.sync_xid`)})
            order by i.performed_at desc limit 5) x
          where u.site_id = any(${sql.param(scope)}::uuid[])`);
        const ruleRows = await tx.select().from(ruleSet);
        const rulesChanged = !cursor || ruleRows.some(isRecent);
        const priceRows = await tx.select().from(priceItem);
        const pricesChanged = !cursor || priceRows.some(isRecent);

        return {
          cursor: encodeCursor({ o: origin, x: edge, s: scope }),
          serverTime: new Date().toISOString(),
          today: day,
          minimumProtocol: SYNC_PROTOCOL - 1,
          company: { name: tenant.name, timezone: tenant.timezone, defaultRuleSetId: tenant.defaultRuleSetId },
          user: { id: user.id, name: user.name, licenseNumber: user.licenseNumber },
          reset: cursor === null,
          removedSiteIds: [...held].filter((id) => !scope.includes(id)),
          visits: visits.map((v) => ({
            id: v.id,
            siteId: v.siteId,
            scheduledOn: v.scheduledOn,
            status: v.status,
            notes: v.notes,
            checkedInAt: v.checkedInAt?.toISOString() ?? null,
            submittedAt: v.submittedAt?.toISOString() ?? null,
            routeOrder: v.routeOrder,
          })),
          sites: sites.map(({ site: s, customerName, customerRules }) => ({
            id: s.id,
            customerId: s.customerId,
            customerName,
            name: s.name,
            address: s.address,
            lat: s.lat,
            lng: s.lng,
            accessNotes: s.accessNotes,
            hours: s.hours,
            ruleSetId: s.ruleSetId ?? customerRules,
            contacts: contacts
              .filter((c) => c.siteId === s.id)
              .map(({ name, email, phone }) => ({ name, email, phone })),
          })),
          units: units.map((u) => ({
            id: u.id,
            siteId: u.siteId,
            tagCode: u.tagCode,
            type: u.type,
            rating: u.rating,
            size: u.size,
            manufacturer: u.manufacturer,
            serial: u.serial,
            manufacturedOn: u.manufacturedOn,
            inServiceOn: u.inServiceOn,
            building: u.building,
            floor: u.floor,
            room: u.room,
            spot: u.spot,
            status: u.status,
            lastDone: Object.fromEntries(Object.entries(u.lastDone).filter(([, date]) => date)) as Record<
              string,
              string
            >,
          })),
          deficiencies: deficiencies.map(({ deficiency: d, siteId }) => ({
            id: d.id,
            unitId: d.unitId,
            siteId,
            type: d.type,
            severity: d.severity,
            note: d.note,
            status: d.status,
            recordedAt: d.recordedAt.toISOString(),
          })),
          inspections: inspections.rows.map((i) => ({
            id: i.id,
            unitId: i.unit_id,
            siteId: i.site_id,
            service: i.service as PullResponse['inspections'][number]['service'],
            passed: i.passed,
            performedAt: new Date(i.performed_at).toISOString(),
            technicianName: i.technician_name,
          })),
          ruleSets: rulesChanged
            ? ruleRows.map((r) => ({
                id: r.id,
                name: r.name,
                codeEdition: r.codeEdition,
                version: r.version,
                rules: r.rules,
              }))
            : null,
          priceItems: pricesChanged
            ? priceRows
                .filter((p) => p.active)
                .map((p) => ({ id: p.id, name: p.name, kind: p.kind, unitPriceCents: p.unitPriceCents }))
            : null,
        };
      },
      { snapshot: true },
    );
    await this.db.tenant(auth.companyId, (tx) => this.touchDevice(tx, auth, deviceId, { lastPullAt: new Date() }));
    return answer;
  }
}
