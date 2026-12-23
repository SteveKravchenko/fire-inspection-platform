import {
  computeDue,
  deriveUnitStatus,
  localDate,
  maxDate,
  UNIT_PLACE_FIELDS,
  unitFields,
  type LastDone,
  type RecordableService,
  type Rules,
  type Service,
  type UnitEventKind,
  type UnitFields,
} from '@fip/core';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Actor } from '../common/audit';
import { conflict, found } from '../common/errors';
import { one, type Tx } from '../db/db';
import {
  company,
  customer,
  deficiency,
  reviewFlag,
  ruleSet,
  serviceDue,
  site,
  unit,
  unitEvent,
  unitFieldChange,
  unitTag,
} from '../db/schema';
import type { newUnit } from '@fip/core';
import type { z } from 'zod';

export type UnitRow = typeof unit.$inferSelect;

export class TagInUse extends Error {
  constructor(
    readonly unitId: string,
    message: string,
  ) {
    super(message);
  }
}

export const describePlace = (u: Pick<UnitFields, 'building' | 'floor' | 'room' | 'spot'>) =>
  [u.building, u.floor && `floor ${u.floor}`, u.room, u.spot].filter(Boolean).join(', ') || 'no location';

export async function addEvent(
  tx: Tx,
  actor: Actor,
  unitId: string,
  kind: UnitEventKind,
  occurredAt: Date,
  summary = '',
  data: Record<string, unknown> = {},
) {
  await tx.insert(unitEvent).values({
    companyId: actor.companyId,
    unitId,
    kind,
    occurredAt,
    actorId: actor.id,
    actorName: actor.name,
    summary,
    data,
  });
}

/** Gives a unit a tag. A code belongs to one unit for good: a retired code is never handed out again. */
export async function assignTag(tx: Tx, actor: Actor, unitId: string, code: string, at: Date) {
  const inserted = await tx
    .insert(unitTag)
    .values({ companyId: actor.companyId, code, unitId, assignedAt: at })
    .onConflictDoNothing()
    .returning({ code: unitTag.code });
  if (inserted.length === 0) {
    const [owner] = await tx
      .select({
        unitId: unitTag.unitId,
        retiredAt: unitTag.retiredAt,
        siteName: site.name,
        building: unit.building,
        floor: unit.floor,
        room: unit.room,
        spot: unit.spot,
      })
      .from(unitTag)
      .innerJoin(unit, eq(unit.id, unitTag.unitId))
      .innerJoin(site, eq(site.id, unit.siteId))
      .where(eq(unitTag.code, code));
    if (owner?.unitId === unitId && !owner.retiredAt) return;
    const where = owner ? `${owner.siteName}, ${describePlace(owner)}` : 'another unit';
    throw new TagInUse(
      owner?.unitId ?? '',
      owner?.retiredAt
        ? `Tag ${code} was retired and cannot be used again.`
        : `Tag ${code} already belongs to a unit at ${where}.`,
    );
  }
  await tx
    .update(unitTag)
    .set({ retiredAt: at })
    .where(and(eq(unitTag.unitId, unitId), sql`${unitTag.code} <> ${code}`, isNull(unitTag.retiredAt)));
  await tx.update(unit).set({ tagCode: code }).where(eq(unit.id, unitId));
  await addEvent(tx, actor, unitId, 'tag_assigned', at, `Tag ${code}`);
}

export async function createUnit(
  tx: Tx,
  actor: Actor,
  input: z.infer<typeof newUnit> & { id?: string; siteId: string; baseline?: LastDone; photoIds?: string[] },
  at: Date,
): Promise<string> {
  const { tagCode, ...fields } = input;
  const row = one(
    await tx
      .insert(unit)
      .values({ ...fields, companyId: actor.companyId })
      .returning({ id: unit.id }),
  );
  await addEvent(tx, actor, row.id, 'installed', at, `Added at ${describePlace(input)}`);
  if (tagCode) await assignTag(tx, actor, row.id, tagCode, at);
  return row.id;
}

/**
 * Applies an edit field by field. The latest edit by the time it was made wins, whichever arrives first; the losing
 * value stays in history. When an edit was made without having seen the current value, the office is told.
 */
export async function changeUnitFields(
  tx: Tx,
  actor: Actor,
  unitId: string,
  changes: Partial<UnitFields>,
  at: Date,
  base?: Partial<UnitFields>,
): Promise<boolean> {
  const [current] = await tx.select().from(unit).where(eq(unit.id, unitId)).for('update');
  found(current, 'Unit');
  const applied: Partial<UnitFields> = {};
  const collisions: string[] = [];
  for (const field of Object.keys(changes) as (keyof UnitFields)[]) {
    if (!(field in unitFields.shape) || changes[field] === undefined) continue;
    const oldValue = current![field];
    const newValue = changes[field];
    if (oldValue === newValue) continue;
    const [latest] = await tx
      .select({ changedAt: unitFieldChange.changedAt, changedBy: unitFieldChange.changedBy })
      .from(unitFieldChange)
      .where(
        and(eq(unitFieldChange.unitId, unitId), eq(unitFieldChange.field, field), eq(unitFieldChange.applied, true)),
      )
      .orderBy(desc(unitFieldChange.changedAt))
      .limit(1);
    const wins = !latest || latest.changedAt <= at;
    if (base && field in base && base[field] !== oldValue && latest)
      collisions.push(
        `${field}: "${String(oldValue ?? '')}" by ${latest.changedBy} and "${String(newValue ?? '')}" by ${actor.name}`,
      );
    await tx.insert(unitFieldChange).values({
      companyId: actor.companyId,
      unitId,
      field,
      oldValue: oldValue === null ? null : String(oldValue),
      newValue: newValue === null ? null : String(newValue),
      changedAt: at,
      changedBy: actor.name,
      applied: wins,
    });
    if (wins) Object.assign(applied, { [field]: newValue });
  }
  if (collisions.length)
    await tx.insert(reviewFlag).values({
      companyId: actor.companyId,
      kind: 'edit_collision',
      unitId,
      detail: `Two edits collided. ${collisions.join('; ')}`,
    });
  if (Object.keys(applied).length === 0) return false;
  const [after] = await tx
    .update(unit)
    .set({ ...applied, updatedAt: new Date() })
    .where(eq(unit.id, unitId))
    .returning();
  const moved = UNIT_PLACE_FIELDS.some((field) => field in applied);
  if (moved) await addEvent(tx, actor, unitId, 'moved', at, `${describePlace(current!)} → ${describePlace(after!)}`);
  const details = Object.keys(applied).filter((field) => !(UNIT_PLACE_FIELDS as readonly string[]).includes(field));
  if (details.length)
    await addEvent(tx, actor, unitId, 'details_changed', at, `Changed ${details.join(', ')}`, { ...applied });
  return true;
}

/** Work that must succeed before it restarts a multi-year interval. A failed monthly or annual was still performed. */
const MUST_PASS: RecordableService[] = ['six_year', 'hydrostatic', 'internal_exam'];

/**
 * Rebuilds status, last service dates and due dates from the records. Everything shown as due comes from here, so it can
 * be re-run at any time with the same result.
 */
export async function recalculate(tx: Tx, companyId: string, unitIds: string[]): Promise<void> {
  const [tenant] = await tx
    .select({ timezone: company.timezone, ruleSetId: company.defaultRuleSetId })
    .from(company)
    .where(eq(company.id, companyId));
  const ruleSets = new Map(
    (await tx.select({ id: ruleSet.id, rules: ruleSet.rules }).from(ruleSet)).map((r) => [r.id, r.rules]),
  );
  for (let start = 0; start < unitIds.length; start += 500) {
    const ids = unitIds.slice(start, start + 500);
    // Always locked in the same order, so two recalculations cannot deadlock.
    const units = await tx
      .select({ unit, siteRules: site.ruleSetId, customerRules: customer.ruleSetId })
      .from(unit)
      .innerJoin(site, eq(site.id, unit.siteId))
      .innerJoin(customer, eq(customer.id, site.customerId))
      .where(inArray(unit.id, ids))
      .orderBy(unit.id)
      .for('update', { of: unit });
    const done = await tx.execute<{ unit_id: string; service: RecordableService; day: string }>(sql`
      select i.unit_id, i.service, to_char(max(i.performed_at at time zone ${tenant!.timezone}), 'YYYY-MM-DD') as day
      from inspection i
      where i.unit_id in ${ids}
        and (i.passed or i.service not in ${MUST_PASS})
        and not exists (select 1 from inspection c where c.corrects_id = i.id)
      group by i.unit_id, i.service`);
    const events = await tx
      .select({ unitId: unitEvent.unitId, kind: unitEvent.kind, occurredAt: unitEvent.occurredAt })
      .from(unitEvent)
      .where(inArray(unitEvent.unitId, ids))
      .orderBy(unitEvent.createdAt);
    const doneBy = new Map<string, LastDone>();
    for (const row of done.rows) doneBy.set(row.unit_id, { ...doneBy.get(row.unit_id), [row.service]: row.day });
    const eventsBy = Map.groupBy(events, (event) => event.unitId);
    const dues: (typeof serviceDue.$inferInsert)[] = [];
    for (const row of units) {
      const recorded = doneBy.get(row.unit.id) ?? {};
      const lastDone: LastDone = {};
      for (const service of new Set([...Object.keys(recorded), ...Object.keys(row.unit.baseline)] as Service[]))
        lastDone[service] = maxDate(recorded[service], row.unit.baseline[service]);
      const status = deriveUnitStatus(
        (eventsBy.get(row.unit.id) ?? []).map((e) => ({ kind: e.kind, occurredAt: e.occurredAt.toISOString() })),
      );
      if (status !== row.unit.status || !sameDates(lastDone, row.unit.lastDone))
        await tx.update(unit).set({ status, lastDone, updatedAt: new Date() }).where(eq(unit.id, row.unit.id));
      if (status !== 'in_service') continue;
      const rules: Rules = ruleSets.get(row.siteRules ?? row.customerRules ?? tenant!.ruleSetId ?? '') ?? {};
      for (const due of computeDue(row.unit, rules, lastDone))
        dues.push({
          companyId,
          unitId: row.unit.id,
          service: due.service,
          lastDoneOn: due.lastDoneOn,
          dueOn: due.dueOn,
          dueSoonDays: due.dueSoonDays,
        });
    }
    await tx.delete(serviceDue).where(inArray(serviceDue.unitId, ids));
    if (dues.length) await tx.insert(serviceDue).values(dues);
  }
}
const sameDates = (a: LastDone, b: LastDone) => {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as Service[]);
  return [...keys].every((key) => (a[key] ?? null) === (b[key] ?? null));
};

export async function today(tx: Tx, companyId: string): Promise<string> {
  const [row] = await tx.select({ timezone: company.timezone }).from(company).where(eq(company.id, companyId));
  return localDate(new Date(), row!.timezone);
}

/**
 * Column names inside subqueries are written out. Drizzle drops the table name in a single-table select, and `id` would
 * then mean the subquery's own column.
 *
 * SQL for a unit's overall state on a day: overdue, needs_info, due or current. Same order as `worstStatus`.
 */
export const unitDueStatus = (day: string) => sql<'overdue' | 'needs_info' | 'due' | 'current'>`(
  select case
    when count(*) = 0 then 'needs_info'
    when bool_or(d.due_on < ${day}::date) then 'overdue'
    when bool_or(d.due_on is null) then 'needs_info'
    when bool_or(d.due_on <= ${day}::date + d.due_soon_days) then 'due'
    else 'current' end
  from service_due d where d.unit_id = unit.id)`;

/** Past its service life: recorded as a deficiency once, so it turns into a quote line. */
export async function flagServiceLife(tx: Tx, companyId: string): Promise<number> {
  const day = await today(tx, companyId);
  const rows = await tx
    .select({ unitId: serviceDue.unitId, dueOn: serviceDue.dueOn })
    .from(serviceDue)
    .where(
      and(
        eq(serviceDue.companyId, companyId),
        eq(serviceDue.service, 'replace'),
        sql`${serviceDue.dueOn} <= ${day}::date`,
        sql`not exists (
      select 1 from deficiency x where x.unit_id = ${serviceDue.unitId} and x.type = 'past_service_life' and x.status <> 'fixed')`,
      ),
    );
  if (rows.length === 0) return 0;
  const added = await tx
    .insert(deficiency)
    .values(
      rows.map((row) => ({
        id: crypto.randomUUID(),
        companyId,
        unitId: row.unitId,
        type: 'past_service_life' as const,
        severity: 'high' as const,
        note: `Reached the end of its service life on ${row.dueOn}.`,
        recordedAt: new Date(),
        recordedBy: 'System',
      })),
    )
    .onConflictDoNothing()
    .returning({ id: deficiency.id });
  return added.length;
}

export const tagProblem = (error: unknown): never => {
  if (error instanceof TagInUse) throw conflict('tag_in_use', error.message);
  throw error;
};
