import {
  addDays,
  baselineInput,
  email,
  EXTINGUISHER_TYPES,
  IMPORT_FIELDS,
  isCalendarDate,
  newUnit,
  TYPE_LABELS,
  type ExtinguisherType,
} from '@fip/core';
import { parse } from 'csv-parse/sync';
import { inArray, sql } from 'drizzle-orm';
import { audit, type Actor } from '../common/audit';
import { invalid } from '../common/errors';
import { one, type Db } from '../db/db';
import { customer, portalUser, site, siteContact, unitTag } from '../db/schema';
import { createUnit, recalculate } from './units';

type Field = (typeof IMPORT_FIELDS)[number]['key'];
type Row = Partial<Record<Field, string>>;
export interface ImportResult {
  rows: number;
  customers: number;
  sites: number;
  units: number;
  errors: { row: number; column: string; message: string }[];
  imported: boolean;
}

const MAX_ROWS = 10_000;

/** What shops write in the type column, tried in order. */
const TYPE_WORDS: [RegExp, ExtinguisherType][] = [
  [/non-?\s?rechargeable|disposable/i, 'nonrechargeable'],
  [/cartridge/i, 'dry_chemical_cartridge'],
  [/stainless/i, 'dry_chemical_stainless'],
  [/clean|halotron|halon|fe-?36/i, 'clean_agent'],
  [/co\s?2|carbon/i, 'co2'],
  [/wet|class k|^k$/i, 'wet_chemical'],
  [/foam|afff|ar-?fff/i, 'foam'],
  [/water|mist/i, 'water'],
  [/dry|abc|bc\b|purple/i, 'dry_chemical'],
];
export function readType(text: string): ExtinguisherType | null {
  const key = text
    .trim()
    .toLowerCase()
    .replaceAll(/[\s-]+/g, '_');
  const exact = EXTINGUISHER_TYPES.find(
    (type) => type === key || TYPE_LABELS[type].toLowerCase() === text.trim().toLowerCase(),
  );
  return exact ?? TYPE_WORDS.find(([pattern]) => pattern.test(text))?.[1] ?? null;
}

/** Accepts 2020-03-15, 3/15/2020, 03/2020, 2020-03 and 2020. A date without a day counts from the 1st, so nothing is due late. */
export function readDate(text: string): string | null {
  const value = text.trim();
  const pad = (n: string) => n.padStart(2, '0');
  let match: RegExpExecArray | null;
  let date = '';
  if ((match = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(value))) date = `${match[1]}-${pad(match[2]!)}-${pad(match[3]!)}`;
  else if ((match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value)))
    date = `${match[3]}-${pad(match[1]!)}-${pad(match[2]!)}`;
  else if ((match = /^(\d{1,2})[/-](\d{4})$/.exec(value))) date = `${match[2]}-${pad(match[1]!)}-01`;
  else if ((match = /^(\d{4})[/-](\d{1,2})$/.exec(value))) date = `${match[1]}-${pad(match[2]!)}-01`;
  else if (/^\d{4}$/.test(value)) date = `${value}-01-01`;
  return isCalendarDate(date) ? date : null;
}

/**
 * Imports customers, sites, contacts and units from one CSV. Everything is checked first and saved in one transaction:
 * either the whole file is imported or nothing is, so a corrected file can simply be sent again.
 */
export async function importRegister(
  db: Db,
  actor: Actor,
  input: { csv: string; mapping: Record<string, string>; dryRun: boolean },
): Promise<ImportResult> {
  let records: Record<string, string>[];
  try {
    records = parse(input.csv, {
      columns: (header: string[]) => header.map((h) => h.trim()),
      bom: true,
      skip_empty_lines: true,
      trim: true,
      relax_column_count: true,
    });
  } catch (error) {
    throw invalid(`The file could not be read as CSV: ${(error as Error).message}`);
  }
  if (records.length === 0) throw invalid('The file has no rows');
  if (records.length > MAX_ROWS) throw invalid(`Import at most ${MAX_ROWS} rows at a time`);
  const columns = new Set(Object.keys(records[0]!));
  for (const field of IMPORT_FIELDS) {
    const column = input.mapping[field.key];
    if ('required' in field && !column) throw invalid(`Choose the column for "${field.label}"`);
    if (column && !columns.has(column)) throw invalid(`The file has no column "${column}"`);
  }

  const errors: ImportResult['errors'] = [];
  const tagRows = new Map<string, number>();
  const latest = addDays(new Date().toISOString().slice(0, 10), 1);
  const parsed = records.map((record, index) => {
    const line = index + 2;
    const row: Row = {};
    for (const { key } of IMPORT_FIELDS)
      row[key] = (input.mapping[key] ? record[input.mapping[key]!] : '')?.trim() ?? '';
    const fail = (key: Field, message: string) =>
      errors.push({ row: line, column: input.mapping[key] ?? key, message });
    for (const key of ['customer', 'site', 'address'] as const) if (!row[key]) fail(key, 'Is empty');
    const date = (key: Field) => {
      if (!row[key]) return null;
      const value = readDate(row[key]);
      if (!value) fail(key, `"${row[key]}" is not a date`);
      else if (value > latest) fail(key, `"${row[key]}" is in the future`);
      return value;
    };
    if (row.contactEmail && !email.safeParse(row.contactEmail).success)
      fail('contactEmail', `"${row.contactEmail}" is not an email address`);
    let unit = null;
    if (row.type || row.tagCode || row.serial) {
      const type = row.type ? readType(row.type) : null;
      if (!type) fail('type', row.type ? `"${row.type}" is not a known extinguisher type` : 'Is empty');
      if (row.tagCode) {
        const earlier = tagRows.get(row.tagCode);
        if (earlier) fail('tagCode', `"${row.tagCode}" is also on row ${earlier}`);
        else tagRows.set(row.tagCode, line);
      }
      const baseline = {
        monthly: date('lastMonthly'),
        annual: date('lastAnnual'),
        six_year: date('lastSixYear'),
        hydrostatic: date('lastHydrostatic'),
      };
      const manufacturedOn = date('manufacturedOn');
      const checked = newUnit.safeParse({
        ...row,
        tagCode: row.tagCode || null,
        type: type ?? 'dry_chemical',
        manufacturedOn,
      });
      if (checked.success)
        unit = {
          ...checked.data,
          baseline: baselineInput.parse(Object.fromEntries(Object.entries(baseline).filter(([, v]) => v))),
        };
      else {
        const issue = checked.error.issues[0]!;
        const key = IMPORT_FIELDS.find((f) => f.key === issue.path[0])?.key ?? 'type';
        fail(key, issue.message);
      }
    }
    return { row, unit, line };
  });

  const key = (text: string) => text.toLowerCase().replaceAll(/\s+/g, ' ');
  return db.tenant(actor.companyId, async (tx) => {
    const codes = [...tagRows.keys()];
    for (let i = 0; i < codes.length; i += 1000) {
      const taken = await tx
        .select({ code: unitTag.code })
        .from(unitTag)
        .where(inArray(unitTag.code, codes.slice(i, i + 1000)));
      for (const { code } of taken)
        errors.push({
          row: tagRows.get(code)!,
          column: input.mapping.tagCode!,
          message: `Tag "${code}" already belongs to a unit`,
        });
    }
    const customers = new Map(
      (await tx.select({ id: customer.id, name: customer.name }).from(customer)).map((c) => [key(c.name), c.id]),
    );
    const sites = new Map(
      (await tx.select({ id: site.id, name: site.name, customerId: site.customerId }).from(site)).map((s) => [
        `${s.customerId}|${key(s.name)}`,
        s.id,
      ]),
    );
    const result: ImportResult = {
      rows: records.length,
      customers: 0,
      sites: 0,
      units: 0,
      errors: errors.sort((a, b) => a.row - b.row).slice(0, 200),
      imported: false,
    };
    const save = !input.dryRun && errors.length === 0;
    const unitIds: string[] = [];
    const now = new Date();
    for (const { row, unit } of parsed) {
      if (!row.customer || !row.site) continue;
      let customerId = customers.get(key(row.customer));
      if (!customerId) {
        customerId = save
          ? one(
              await tx
                .insert(customer)
                .values({ companyId: actor.companyId, name: row.customer })
                .returning({ id: customer.id }),
            ).id
          : `new:${key(row.customer)}`;
        customers.set(key(row.customer), customerId);
        result.customers += 1;
      }
      const siteKey = `${customerId}|${key(row.site)}`;
      let siteId = sites.get(siteKey);
      if (!siteId) {
        siteId = save
          ? one(
              await tx
                .insert(site)
                .values({ companyId: actor.companyId, customerId, name: row.site, address: row.address! })
                .returning({ id: site.id }),
            ).id
          : `new:${siteKey}`;
        sites.set(siteKey, siteId);
        result.sites += 1;
      }
      if (save && row.contactEmail) {
        const address = email.parse(row.contactEmail);
        const name = row.contactName || address;
        const portal = one(
          await tx
            .insert(portalUser)
            .values({ companyId: actor.companyId, email: address, name })
            .onConflictDoUpdate({ target: [portalUser.companyId, portalUser.email], set: { updatedAt: sql`now()` } })
            .returning({ id: portalUser.id }),
        );
        await tx
          .insert(siteContact)
          .values({
            companyId: actor.companyId,
            siteId,
            name,
            email: address,
            phone: row.contactPhone ?? '',
            portalUserId: portal.id,
          })
          .onConflictDoNothing();
      }
      if (unit) {
        if (save) unitIds.push(await createUnit(tx, actor, { ...unit, siteId }, now));
        result.units += 1;
      }
    }
    if (save) {
      await recalculate(tx, actor.companyId, unitIds);
      await audit(tx, actor, 'register.imported', {
        type: 'import',
        after: { customers: result.customers, sites: result.sites, units: result.units },
      });
      result.imported = true;
    }
    return result;
  });
}
