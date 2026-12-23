import { Controller, Delete, Get, HttpCode, Inject, Patch, Post, Put, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  assignTagInput,
  bulkUnitInput,
  can,
  contactInput,
  customerInput,
  DUE_STATUSES,
  EXTINGUISHER_TYPES,
  importInput,
  siteInput,
  SERVICES,
  toCsv,
  UNIT_STATUSES,
  unitInput,
  unitUpdateInput,
  uuid,
} from '@fip/core';
import { and, asc, count, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Response } from 'express';
import { z } from 'zod';
import { audit, diff } from '../common/audit';
import { Auth, Staff, type StaffAuth } from '../common/auth';
import { forbidden, found, invalid } from '../common/errors';
import { contains, keyset, pageQuery } from '../common/page';
import { Filters, Id, Input } from '../common/zod';
import { Db, one, type Tx } from '../db/db';
import {
  customer,
  deficiency,
  inspection,
  portalUser,
  ruleSet,
  serviceDue,
  site,
  siteContact,
  unit,
  unitEvent,
  unitFieldChange,
  unitTag,
  visit,
} from '../db/schema';
import { FileService } from '../files/file.service';
import { PdfRenderer } from '../reports/pdf';
import { importRegister } from './import';
import { labelSheet, LABEL_FORMATS, newTagCode } from './labels';
import {
  addEvent,
  assignTag,
  changeUnitFields,
  createUnit,
  recalculate,
  tagProblem,
  today,
  unitDueStatus,
} from './units';

const listQuery = pageQuery.extend({ q: z.string().trim().max(100).optional() });
const siteQuery = listQuery.extend({ customerId: uuid.optional() });
const unitQuery = listQuery.extend({
  siteId: uuid.optional(),
  type: z.enum(EXTINGUISHER_TYPES).optional(),
  status: z.enum([...DUE_STATUSES, ...UNIT_STATUSES]).optional(),
});
const customerUpdate = customerInput.partial();
const siteUpdate = siteInput.omit({ customerId: true }).partial();
const contactUpdate = contactInput.omit({ siteId: true }).partial();
const labelInput = z.object({
  format: z.enum(LABEL_FORMATS),
  /** Print labels for these units. Units without a tag get a new code. */
  unitIds: z.array(uuid).max(600).default([]),
  /** Or print this many new codes to stick on and scan later. */
  blanks: z.number().int().min(0).max(300).default(0),
});
const retireInput = z.object({
  status: z.enum(['out_of_service', 'in_service', 'removed', 'found']),
  note: z.string().trim().max(500).default(''),
});

@ApiTags('Register')
@Controller()
export class RegisterController {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(FileService) private readonly files: FileService,
    @Inject(PdfRenderer) private readonly pdf: PdfRenderer,
  ) {}

  @Staff('view_all_records')
  @Get('customers')
  customers(@Auth() auth: StaffAuth, @Filters(listQuery) query: z.infer<typeof listQuery>) {
    const keys = keyset(customer.name, customer.id, 'asc', query);
    return this.db.tenant(auth.companyId, async (tx) => {
      const rows = await tx
        .select({
          id: customer.id,
          name: customer.name,
          billingName: customer.billingName,
          billingEmail: customer.billingEmail,
          sites: sql<number>`(select count(*)::int from site s where s.customer_id = customer.id and s.archived_at is null)`,
          units: sql<number>`(select count(*)::int from unit u join site s on s.id = u.site_id where s.customer_id = customer.id and u.status = 'in_service')`,
          sortKey: keys.sortKey,
        })
        .from(customer)
        .where(and(isNull(customer.archivedAt), query.q ? contains(customer.name, query.q) : undefined, keys.where))
        .orderBy(...keys.orderBy)
        .limit(keys.limit);
      return keys.page(rows, (row) => row.id);
    });
  }

  @Staff('view_all_records')
  @Get('customers/:id')
  customer(@Auth() auth: StaffAuth, @Id() id: string) {
    return this.db.tenant(auth.companyId, async (tx) => {
      const { companyId: _c, ...row } = found(
        (await tx.select().from(customer).where(eq(customer.id, id)))[0],
        'Customer',
      );
      return row;
    });
  }

  @Staff('manage_register')
  @Post('customers')
  createCustomer(@Auth() auth: StaffAuth, @Input(customerInput) body: z.infer<typeof customerInput>) {
    return this.db.tenant(auth.companyId, async (tx) => {
      await this.checkRuleSet(tx, body.ruleSetId);
      const row = one(
        await tx
          .insert(customer)
          .values({ ...body, companyId: auth.companyId })
          .returning({ id: customer.id }),
      );
      await audit(tx, auth, 'customer.created', { type: 'customer', id: row.id, after: body });
      return row;
    });
  }

  @Staff('manage_register')
  @Patch('customers/:id')
  @HttpCode(204)
  async updateCustomer(
    @Auth() auth: StaffAuth,
    @Id() id: string,
    @Input(customerUpdate) body: z.infer<typeof customerUpdate>,
  ) {
    await this.db.tenant(auth.companyId, async (tx) => {
      const row = found((await tx.select().from(customer).where(eq(customer.id, id)))[0], 'Customer');
      const change = diff(row, body);
      if (!change) return;
      await this.checkRuleSet(tx, body.ruleSetId);
      await tx
        .update(customer)
        .set({ ...body, updatedAt: new Date() })
        .where(eq(customer.id, id));
      await audit(tx, auth, 'customer.updated', { type: 'customer', id, ...change });
      // Phones get the customer's name and rule set with the site, so its sites are sent again.
      if (change.after.name || 'ruleSetId' in change.after)
        await tx.update(site).set({ updatedAt: new Date() }).where(eq(site.customerId, id));
      if ('ruleSetId' in change.after) await this.recalculateWhere(tx, auth.companyId, eq(site.customerId, id));
    });
  }

  private async checkRuleSet(tx: Tx, id: string | null | undefined) {
    if (id) found((await tx.select({ id: ruleSet.id }).from(ruleSet).where(eq(ruleSet.id, id)))[0], 'Rule set');
  }
  private async recalculateWhere(tx: Tx, companyId: string, where: ReturnType<typeof eq>) {
    const rows = await tx.select({ id: unit.id }).from(unit).innerJoin(site, eq(site.id, unit.siteId)).where(where);
    await recalculate(
      tx,
      companyId,
      rows.map((row) => row.id),
    );
  }

  /** Units per state for each site, counted in one pass. */
  private siteCounts(day: string) {
    return sql<Record<string, number>>`(
      select coalesce(jsonb_object_agg(x.state, x.n), '{}') from (
        select case when unit.status = 'in_service' then ${unitDueStatus(day)} else unit.status end as state, count(*)::int as n
        from unit where unit.site_id = ${site.id} and unit.status <> 'removed' group by 1) x)`;
  }

  @Staff('view_all_records')
  @Get('sites')
  sites(@Auth() auth: StaffAuth, @Filters(siteQuery) query: z.infer<typeof siteQuery>) {
    const keys = keyset(site.name, site.id, 'asc', query);
    return this.db.tenant(auth.companyId, async (tx) => {
      const day = await today(tx, auth.companyId);
      const rows = await tx
        .select({
          id: site.id,
          name: site.name,
          address: site.address,
          customerId: site.customerId,
          customerName: customer.name,
          counts: this.siteCounts(day),
          sortKey: keys.sortKey,
        })
        .from(site)
        .innerJoin(customer, eq(customer.id, site.customerId))
        .where(
          and(
            isNull(site.archivedAt),
            query.customerId ? eq(site.customerId, query.customerId) : undefined,
            query.q
              ? or(contains(site.name, query.q), contains(site.address, query.q), contains(customer.name, query.q))
              : undefined,
            keys.where,
          ),
        )
        .orderBy(...keys.orderBy)
        .limit(keys.limit);
      return keys.page(rows, (row) => row.id);
    });
  }

  @Staff('view_all_records')
  @Get('sites/:id')
  site(@Auth() auth: StaffAuth, @Id() id: string) {
    return this.db.tenant(auth.companyId, async (tx) => {
      const day = await today(tx, auth.companyId);
      const [row] = await tx
        .select({ site, customerName: customer.name, counts: this.siteCounts(day) })
        .from(site)
        .innerJoin(customer, eq(customer.id, site.customerId))
        .where(eq(site.id, id));
      const {
        site: { companyId: _c, syncXid: _x, ...fields },
        ...rest
      } = found(row, 'Site');
      const contacts = await tx
        .select({
          id: siteContact.id,
          name: siteContact.name,
          email: siteContact.email,
          phone: siteContact.phone,
          receivesReports: siteContact.receivesReports,
          portalAccess: sql<boolean>`${siteContact.portalUserId} is not null`,
        })
        .from(siteContact)
        .where(eq(siteContact.siteId, id))
        .orderBy(asc(siteContact.name));
      return { ...fields, ...rest, contacts };
    });
  }

  @Staff('manage_register')
  @Post('sites')
  createSite(@Auth() auth: StaffAuth, @Input(siteInput) body: z.infer<typeof siteInput>) {
    return this.db.tenant(auth.companyId, async (tx) => {
      found(
        (await tx.select({ id: customer.id }).from(customer).where(eq(customer.id, body.customerId)))[0],
        'Customer',
      );
      await this.checkRuleSet(tx, body.ruleSetId);
      const row = one(
        await tx
          .insert(site)
          .values({ ...body, companyId: auth.companyId })
          .returning({ id: site.id }),
      );
      await audit(tx, auth, 'site.created', { type: 'site', id: row.id, after: body });
      return row;
    });
  }

  @Staff('manage_register')
  @Patch('sites/:id')
  @HttpCode(204)
  async updateSite(@Auth() auth: StaffAuth, @Id() id: string, @Input(siteUpdate) body: z.infer<typeof siteUpdate>) {
    await this.db.tenant(auth.companyId, async (tx) => {
      const row = found((await tx.select().from(site).where(eq(site.id, id)))[0], 'Site');
      const change = diff(row, body);
      if (!change) return;
      await this.checkRuleSet(tx, body.ruleSetId);
      await tx
        .update(site)
        .set({ ...body, updatedAt: new Date() })
        .where(eq(site.id, id));
      await audit(tx, auth, 'site.updated', { type: 'site', id, ...change });
      if ('ruleSetId' in change.after) await this.recalculateWhere(tx, auth.companyId, eq(site.id, id));
    });
  }

  private async portalUserFor(tx: Tx, companyId: string, contact: { email: string; name: string }) {
    const [row] = await tx
      .insert(portalUser)
      .values({ companyId, email: contact.email, name: contact.name })
      .onConflictDoUpdate({ target: [portalUser.companyId, portalUser.email], set: { updatedAt: new Date() } })
      .returning({ id: portalUser.id });
    return row!.id;
  }

  @Staff('manage_register')
  @Post('site-contacts')
  addContact(@Auth() auth: StaffAuth, @Input(contactInput) body: z.infer<typeof contactInput>) {
    return this.db.tenant(auth.companyId, async (tx) => {
      found((await tx.select({ id: site.id }).from(site).where(eq(site.id, body.siteId)))[0], 'Site');
      const { portalAccess, ...fields } = body;
      const portalUserId = portalAccess ? await this.portalUserFor(tx, auth.companyId, body) : null;
      const [row] = await tx
        .insert(siteContact)
        .values({ ...fields, portalUserId, companyId: auth.companyId })
        .onConflictDoNothing()
        .returning({ id: siteContact.id });
      if (!row) throw invalid('This site already has a contact with that email');
      await tx.update(site).set({ updatedAt: new Date() }).where(eq(site.id, body.siteId));
      await audit(tx, auth, 'contact.created', { type: 'site_contact', id: row.id, after: body });
      return row;
    });
  }

  @Staff('manage_register')
  @Patch('site-contacts/:id')
  @HttpCode(204)
  async updateContact(
    @Auth() auth: StaffAuth,
    @Id() id: string,
    @Input(contactUpdate) body: z.infer<typeof contactUpdate>,
  ) {
    await this.db.tenant(auth.companyId, async (tx) => {
      const row = found((await tx.select().from(siteContact).where(eq(siteContact.id, id)))[0], 'Contact');
      const { portalAccess, ...fields } = body;
      const merged = { ...row, ...fields };
      const access = portalAccess ?? row.portalUserId !== null;
      // Portal access follows the email, so a changed address must not keep the old person's access.
      const portalUserId = access ? await this.portalUserFor(tx, auth.companyId, merged) : null;
      await tx
        .update(siteContact)
        .set({ ...fields, portalUserId, updatedAt: new Date() })
        .where(eq(siteContact.id, id));
      await tx.update(site).set({ updatedAt: new Date() }).where(eq(site.id, row.siteId));
      await audit(tx, auth, 'contact.updated', { type: 'site_contact', id, ...diff(row, { ...fields, portalUserId }) });
    });
  }

  @Staff('manage_register')
  @Delete('site-contacts/:id')
  @HttpCode(204)
  async removeContact(@Auth() auth: StaffAuth, @Id() id: string) {
    await this.db.tenant(auth.companyId, async (tx) => {
      const [row] = await tx.delete(siteContact).where(eq(siteContact.id, id)).returning();
      found(row, 'Contact');
      await tx.update(site).set({ updatedAt: new Date() }).where(eq(site.id, row!.siteId));
      await audit(tx, auth, 'contact.removed', { type: 'site_contact', id, before: row });
    });
  }

  @Staff('view_all_records')
  @Get('units')
  units(@Auth() auth: StaffAuth, @Filters(unitQuery) query: z.infer<typeof unitQuery>) {
    const keys = keyset(unit.createdAt, unit.id, 'asc', query);
    return this.db.tenant(auth.companyId, async (tx) => {
      const day = await today(tx, auth.companyId);
      const state = query.status;
      const byDue = (DUE_STATUSES as readonly string[]).includes(state ?? '');
      const rows = await tx
        .select({
          id: unit.id,
          siteId: unit.siteId,
          siteName: site.name,
          tagCode: unit.tagCode,
          type: unit.type,
          rating: unit.rating,
          size: unit.size,
          manufacturer: unit.manufacturer,
          serial: unit.serial,
          manufacturedOn: unit.manufacturedOn,
          building: unit.building,
          floor: unit.floor,
          room: unit.room,
          spot: unit.spot,
          status: unit.status,
          due: unitDueStatus(day),
          nextDueOn: sql<string | null>`(select min(d.due_on)::text from service_due d where d.unit_id = ${unit.id})`,
          openDeficiencies: sql<number>`(select count(*)::int from deficiency x where x.unit_id = ${unit.id} and x.status <> 'fixed')`,
          sortKey: keys.sortKey,
        })
        .from(unit)
        .innerJoin(site, eq(site.id, unit.siteId))
        .where(
          and(
            query.siteId ? eq(unit.siteId, query.siteId) : undefined,
            query.type ? eq(unit.type, query.type) : undefined,
            state && !byDue ? sql`${unit.status} = ${state}` : undefined,
            state && byDue ? and(eq(unit.status, 'in_service'), sql`${unitDueStatus(day)} = ${state}`) : undefined,
            !state ? sql`${unit.status} <> 'removed'` : undefined,
            query.q
              ? or(
                  ...[unit.tagCode, unit.serial, unit.building, unit.room, unit.spot, unit.manufacturer].map((column) =>
                    contains(column, query.q!),
                  ),
                )
              : undefined,
            keys.where,
          ),
        )
        .orderBy(...keys.orderBy)
        .limit(keys.limit);
      return keys.page(rows, (row) => row.id);
    });
  }

  @Staff('add_equipment')
  @Post('units')
  addUnit(@Auth() auth: StaffAuth, @Input(unitInput) body: z.infer<typeof unitInput>) {
    if (auth.role === 'technician') throw forbidden('Technicians add equipment on site, in the mobile app');
    return this.db
      .tenant(auth.companyId, async (tx) => {
        found((await tx.select({ id: site.id }).from(site).where(eq(site.id, body.siteId)))[0], 'Site');
        const id = await createUnit(tx, auth, body, new Date());
        await recalculate(tx, auth.companyId, [id]);
        await audit(tx, auth, 'unit.created', { type: 'unit', id, after: body });
        return { id };
      })
      .catch(tagProblem);
  }

  @Staff('view_all_records')
  @Get('units/:id')
  unit(@Auth() auth: StaffAuth, @Id() id: string) {
    return this.db.tenant(auth.companyId, async (tx) => {
      const day = await today(tx, auth.companyId);
      const [row] = await tx
        .select({ unit, siteName: site.name, customerName: customer.name, due: unitDueStatus(day) })
        .from(unit)
        .innerJoin(site, eq(site.id, unit.siteId))
        .innerJoin(customer, eq(customer.id, site.customerId))
        .where(eq(unit.id, id));
      const {
        unit: { companyId: _c, syncXid: _x, ...fields },
        ...rest
      } = found(row, 'Unit');
      const services = await tx
        .select({
          service: serviceDue.service,
          lastDoneOn: serviceDue.lastDoneOn,
          dueOn: serviceDue.dueOn,
          dueSoonDays: serviceDue.dueSoonDays,
        })
        .from(serviceDue)
        .where(eq(serviceDue.unitId, id));
      services.sort((a, b) => SERVICES.indexOf(a.service) - SERVICES.indexOf(b.service));
      return {
        ...fields,
        ...rest,
        today: day,
        services,
        photos: [...(await this.files.links(tx, fields.photoIds)).values()],
      };
    });
  }

  /** Everything that ever happened to a unit, newest first. */
  @Staff('view_all_records')
  @Get('units/:id/history')
  history(@Auth() auth: StaffAuth, @Id() id: string) {
    return this.db.tenant(auth.companyId, async (tx) => {
      found((await tx.select({ id: unit.id }).from(unit).where(eq(unit.id, id)))[0], 'Unit');
      const [events, inspections, deficiencies, tags, edits] = [
        await tx
          .select()
          .from(unitEvent)
          .where(eq(unitEvent.unitId, id))
          .orderBy(desc(unitEvent.occurredAt))
          .limit(500),
        await tx
          .select()
          .from(inspection)
          .where(eq(inspection.unitId, id))
          .orderBy(desc(inspection.performedAt), desc(inspection.receivedAt))
          .limit(500),
        await tx
          .select()
          .from(deficiency)
          .where(eq(deficiency.unitId, id))
          .orderBy(desc(deficiency.recordedAt))
          .limit(200),
        await tx.select().from(unitTag).where(eq(unitTag.unitId, id)).orderBy(desc(unitTag.assignedAt)),
        await tx
          .select()
          .from(unitFieldChange)
          .where(eq(unitFieldChange.unitId, id))
          .orderBy(desc(unitFieldChange.changedAt))
          .limit(200),
      ];
      const links = await this.files.links(
        tx,
        deficiencies.flatMap((d) => d.photoIds),
      );
      return {
        events: events.map(({ companyId: _c, ...row }) => row),
        inspections: inspections.map(({ companyId: _c, syncXid: _x, ...row }) => row),
        deficiencies: deficiencies.map(({ companyId: _c, syncXid: _x, ...row }) => ({
          ...row,
          photos: row.photoIds.map((p) => links.get(p) ?? null),
        })),
        tags: tags.map(({ companyId: _c, ...row }) => row),
        edits: edits.map(({ companyId: _c, ...row }) => row),
      };
    });
  }

  @Staff('manage_register')
  @Patch('units/:id')
  @HttpCode(204)
  async updateUnit(
    @Auth() auth: StaffAuth,
    @Id() id: string,
    @Input(unitUpdateInput) body: z.infer<typeof unitUpdateInput>,
  ) {
    await this.db.tenant(auth.companyId, async (tx) => {
      const before = found((await tx.select().from(unit).where(eq(unit.id, id)))[0], 'Unit');
      if (!(await changeUnitFields(tx, auth, id, body, new Date()))) return;
      await recalculate(tx, auth.companyId, [id]);
      await audit(tx, auth, 'unit.updated', { type: 'unit', id, ...diff(before, body) });
    });
  }

  @Staff('manage_register')
  @Post('units/bulk')
  @HttpCode(200)
  bulk(@Auth() auth: StaffAuth, @Input(bulkUnitInput) body: z.infer<typeof bulkUnitInput>) {
    return this.db.tenant(auth.companyId, async (tx) => {
      const ids = (
        await tx.select({ id: unit.id }).from(unit).where(inArray(unit.id, body.unitIds)).orderBy(unit.id)
      ).map((row) => row.id);
      if (ids.length !== new Set(body.unitIds).size)
        throw invalid('Some of these units no longer exist. Reload the list.');
      const now = new Date();
      let changed = 0;
      for (const id of ids) if (await changeUnitFields(tx, auth, id, body.changes, now)) changed += 1;
      await recalculate(tx, auth.companyId, ids);
      await audit(tx, auth, 'unit.bulk_updated', { type: 'unit', after: { unitIds: ids, changes: body.changes } });
      return { changed };
    });
  }

  @Staff('manage_register')
  @Put('units/:id/tag')
  @HttpCode(204)
  async setTag(@Auth() auth: StaffAuth, @Id() id: string, @Input(assignTagInput) body: z.infer<typeof assignTagInput>) {
    await this.db
      .tenant(auth.companyId, async (tx) => {
        found((await tx.select({ id: unit.id }).from(unit).where(eq(unit.id, id)))[0], 'Unit');
        await assignTag(tx, auth, id, body.tagCode, new Date());
        await audit(tx, auth, 'unit.tag_changed', { type: 'unit', id, after: body });
      })
      .catch(tagProblem);
  }

  /** Records that a unit was taken out, put back, found or removed for good. The status follows from the event. */
  @Staff('manage_register')
  @Post('units/:id/status')
  @HttpCode(204)
  async setStatus(@Auth() auth: StaffAuth, @Id() id: string, @Input(retireInput) body: z.infer<typeof retireInput>) {
    const kind = {
      out_of_service: 'taken_out',
      in_service: 'put_in_service',
      removed: 'removed',
      found: 'found',
    } as const;
    await this.db.tenant(auth.companyId, async (tx) => {
      const row = found((await tx.select().from(unit).where(eq(unit.id, id)).for('update'))[0], 'Unit');
      if (row.status === 'removed') throw invalid('This unit was removed. Add it as a new unit instead.');
      await addEvent(tx, auth, id, kind[body.status], new Date(), body.note);
      await recalculate(tx, auth.companyId, [id]);
      await audit(tx, auth, `unit.${kind[body.status]}`, { type: 'unit', id, after: { note: body.note } });
    });
  }

  @Staff('manage_register')
  @Post('tags/labels')
  @HttpCode(200)
  async labels(@Auth() auth: StaffAuth, @Input(labelInput) body: z.infer<typeof labelInput>, @Res() res: Response) {
    const labels = await this.db.tenant(auth.companyId, async (tx) => {
      const units = body.unitIds.length
        ? await tx
            .select({ unit, siteName: site.name })
            .from(unit)
            .innerJoin(site, eq(site.id, unit.siteId))
            .where(inArray(unit.id, body.unitIds))
            .orderBy(asc(site.name), asc(unit.building), asc(unit.floor), asc(unit.room))
        : [];
      const out: { code: string; title: string; detail: string }[] = [];
      for (const row of units) {
        let code = row.unit.tagCode;
        if (!code) {
          code = newTagCode();
          await assignTag(tx, auth, row.unit.id, code, new Date());
        }
        out.push({
          code,
          title: row.siteName,
          detail: [row.unit.building, row.unit.floor, row.unit.room, row.unit.spot].filter(Boolean).join(' · '),
        });
      }
      for (let i = 0; i < body.blanks; i++) out.push({ code: newTagCode(), title: '', detail: '' });
      if (out.length === 0) throw invalid('Choose units or a number of blank labels');
      await audit(tx, auth, 'tags.printed', { type: 'unit', after: { count: out.length, format: body.format } });
      return out;
    });
    const pdf = await this.pdf.render(await labelSheet(labels, body.format), { labels: true });
    res.type('application/pdf').setHeader('Content-Disposition', 'attachment; filename="tag-labels.pdf"').send(pdf);
  }

  @Staff('manage_register')
  @Post('imports')
  @HttpCode(200)
  import(@Auth() auth: StaffAuth, @Input(importInput) body: z.infer<typeof importInput>) {
    return importRegister(this.db, auth, body);
  }

  @Staff('view_all_records')
  @Get('dashboard')
  dashboard(@Auth() auth: StaffAuth) {
    return this.db.tenant(auth.companyId, async (tx) => {
      const day = await today(tx, auth.companyId);
      const { rows } = await tx.execute<Record<string, number>>(sql`
        with states as (
          select unit.status, ${unitDueStatus(day)} as due from unit where unit.status <> 'removed')
        select
          (select count(*)::int from states where status = 'in_service') as "inService",
          (select count(*)::int from states where status = 'in_service' and due = 'overdue') as overdue,
          (select count(*)::int from states where status = 'in_service' and due = 'due') as due,
          (select count(*)::int from states where status = 'in_service' and due = 'needs_info') as "needsInfo",
          (select count(*)::int from states where status = 'missing') as missing,
          (select count(*)::int from deficiency where status <> 'fixed') as "openDeficiencies",
          (select count(*)::int from quote where status = 'sent') as "quotesWaiting",
          (select coalesce(sum(total_cents), 0)::int from quote where status = 'sent') as "quotesWaitingCents",
          (select count(*)::int from work_order where status = 'to_schedule') as "workToSchedule",
          (select count(*)::int from visit where scheduled_on = ${day}::date and status <> 'cancelled') as "visitsToday",
          (select count(*)::int from review_flag where resolved_at is null) as "toReview",
          (select count(*)::int from service_request where resolved_at is null) as "serviceRequests"`);
      const visits = await tx
        .select({
          id: visit.id,
          siteName: site.name,
          status: visit.status,
          technicianName: sql<string | null>`(select name from app_user where id = ${visit.technicianId})`,
        })
        .from(visit)
        .innerJoin(site, eq(site.id, visit.siteId))
        .where(and(eq(visit.scheduledOn, day), sql`${visit.status} <> 'cancelled'`))
        .orderBy(asc(visit.routeOrder), asc(site.name))
        .limit(50);
      const setup = one(
        await tx
          .select({ customers: count(), withRules: sql<number>`count(${customer.ruleSetId})::int` })
          .from(customer),
      );
      return { today: day, ...rows[0]!, visits, hasCustomers: setup.customers > 0 };
    });
  }

  @Staff('view_all_records')
  @Get('compliance-summary')
  compliance(@Auth() auth: StaffAuth) {
    return this.db.tenant(auth.companyId, async (tx) => ({ items: await this.complianceRows(tx, auth.companyId) }));
  }

  @Staff('view_all_records')
  @Get('exports/compliance.csv')
  async complianceCsv(@Auth() auth: StaffAuth, @Res() res: Response) {
    const rows = await this.db.tenant(auth.companyId, (tx) => this.complianceRows(tx, auth.companyId));
    const header = [
      'Customer',
      'Sites',
      'Units in service',
      'Current',
      'Due',
      'Overdue',
      'Needs dates',
      'Missing',
      'Open deficiencies',
    ];
    sendCsv(
      res,
      'compliance-summary.csv',
      toCsv(
        header,
        rows.map((r) => [
          r.name,
          r.sites,
          r.inService,
          r.current,
          r.due,
          r.overdue,
          r.needsInfo,
          r.missing,
          r.openDeficiencies,
        ]),
      ),
    );
  }

  private async complianceRows(tx: Tx, companyId: string) {
    const day = await today(tx, companyId);
    const { rows } = await tx.execute<
      { id: string; name: string } & Record<
        'sites' | 'inService' | 'current' | 'due' | 'overdue' | 'needsInfo' | 'missing' | 'openDeficiencies',
        number
      >
    >(sql`
      with states as (
        select unit.id, unit.site_id, unit.status, ${unitDueStatus(day)} as due,
          (select count(*)::int from deficiency x where x.unit_id = unit.id and x.status <> 'fixed') as deficiencies
        from unit where unit.status <> 'removed')
      select c.id, c.name,
        count(distinct s.id)::int as sites,
        count(u.id) filter (where u.status = 'in_service')::int as "inService",
        count(u.id) filter (where u.status = 'in_service' and u.due = 'current')::int as current,
        count(u.id) filter (where u.status = 'in_service' and u.due = 'due')::int as due,
        count(u.id) filter (where u.status = 'in_service' and u.due = 'overdue')::int as overdue,
        count(u.id) filter (where u.status = 'in_service' and u.due = 'needs_info')::int as "needsInfo",
        count(u.id) filter (where u.status = 'missing')::int as missing,
        coalesce(sum(u.deficiencies), 0)::int as "openDeficiencies"
      from customer c
      left join site s on s.customer_id = c.id and s.archived_at is null
      left join states u on u.site_id = s.id
      where c.archived_at is null
      group by c.id order by c.name limit 2000`);
    return rows;
  }

  @Staff()
  @Get('search')
  search(@Auth() auth: StaffAuth, @Filters(listQuery) query: z.infer<typeof listQuery>) {
    if (!can(auth.role, 'view_all_records')) throw forbidden();
    return this.db.tenant(auth.companyId, async (tx) => {
      if (!query.q) return { units: [], sites: [], customers: [] };
      return {
        units: await tx
          .select({ id: unit.id, tagCode: unit.tagCode, serial: unit.serial, siteName: site.name })
          .from(unit)
          .innerJoin(site, eq(site.id, unit.siteId))
          .where(or(contains(unit.tagCode, query.q), contains(unit.serial, query.q)))
          .limit(8),
        sites: await tx
          .select({ id: site.id, name: site.name, address: site.address })
          .from(site)
          .where(or(contains(site.name, query.q), contains(site.address, query.q)))
          .limit(8),
        customers: await tx
          .select({ id: customer.id, name: customer.name })
          .from(customer)
          .where(contains(customer.name, query.q))
          .limit(8),
      };
    });
  }
}

export function sendCsv(res: Response, filename: string, csv: string) {
  // The byte order mark makes Excel read the file as UTF-8.
  res
    .type('text/csv; charset=utf-8')
    .setHeader('Content-Disposition', `attachment; filename="${filename}"`)
    .send(`\ufeff${csv}`);
}
