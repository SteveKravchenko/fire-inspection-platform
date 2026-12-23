import { Controller, Get, HttpCode, Inject, Patch, Post, Put, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  addDays,
  agreementInput,
  bulkVisitInput,
  correctionInput,
  isoDate,
  RECORDABLE_SERVICES,
  sendInput,
  SERVICE_LABELS,
  toCsv,
  TYPE_LABELS,
  uuid,
  VISIT_STATUSES,
  visitInput,
  visitUpdateInput,
  type Service,
} from '@fip/core';
import { and, asc, desc, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import type { Response } from 'express';
import { z } from 'zod';
import { audit, diff } from '../common/audit';
import { Auth, requirePlan, Staff, type AppRequest, type StaffAuth } from '../common/auth';
import { conflict, found, invalid } from '../common/errors';
import { idempotencyKeyOf, onceSlow } from '../common/idempotency';
import { keyset, pageQuery } from '../common/page';
import { Filters, Id, Input } from '../common/zod';
import { Db, isUniqueViolation, one, type Tx } from '../db/db';
import {
  appUser,
  company,
  customer,
  deficiency,
  inspection,
  report,
  reviewFlag,
  serviceAgreement,
  serviceDue,
  serviceRequest,
  signature,
  site,
  unit,
  visit,
  workOrder,
} from '../db/schema';
import { FileService } from '../files/file.service';
import { addEvent, recalculate, today, unitDueStatus } from '../register/units';
import { sendCsv } from '../register/register.controller';
import { ReportService } from '../reports/report.service';
import { suggestRoute } from './route';

const dueQuery = z.object({
  days: z.coerce
    .number()
    .int()
    .pipe(z.union([z.literal(30), z.literal(60), z.literal(90)]))
    .default(30),
});
const visitQuery = z.object({ from: isoDate, to: isoDate, technicianId: uuid.optional() });
const inspectionQuery = pageQuery.extend({
  from: isoDate.optional(),
  to: isoDate.optional(),
  siteId: uuid.optional(),
  service: z.enum(RECORDABLE_SERVICES).optional(),
  result: z.enum(['passed', 'failed']).optional(),
});
const submittedQuery = pageQuery.extend({ status: z.enum(VISIT_STATUSES).optional(), siteId: uuid.optional() });
const routeInput = z.object({ technicianId: uuid, date: isoDate });
const agreementUpdate = agreementInput.omit({ siteId: true });

@ApiTags('Scheduling and inspections')
@Controller()
export class ScheduleController {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(FileService) private readonly files: FileService,
    @Inject(ReportService) private readonly reports: ReportService,
  ) {}

  /** Everything coming due in the window, plus what is overdue or has no known date, grouped by site. */
  @Staff('schedule')
  @Get('due')
  due(@Auth() auth: StaffAuth, @Filters(dueQuery) query: z.infer<typeof dueQuery>) {
    return this.db.tenant(auth.companyId, async (tx) => {
      const day = await today(tx, auth.companyId);
      const until = addDays(day, query.days);
      const { rows } = await tx.execute<{
        siteId: string;
        siteName: string;
        address: string;
        customerName: string;
        units: number;
        overdue: number;
        needsInfo: number;
        earliest: string | null;
        services: Partial<Record<Service, number>>;
        nextVisitOn: string | null;
      }>(sql`
        with due as (
          select u.site_id, d.unit_id, d.service, d.due_on from service_due d join unit u on u.id = d.unit_id
          where d.due_on <= ${until}::date or d.due_on is null),
        by_service as (select site_id, service, count(*)::int as n from due group by 1, 2)
        select s.id as "siteId", s.name as "siteName", s.address, c.name as "customerName",
          count(distinct due.unit_id)::int as units,
          count(distinct due.unit_id) filter (where due.due_on < ${day}::date)::int as overdue,
          count(distinct due.unit_id) filter (where due.due_on is null)::int as "needsInfo",
          min(due.due_on)::text as earliest,
          (select jsonb_object_agg(b.service, b.n) from by_service b where b.site_id = s.id) as services,
          (select min(v.scheduled_on)::text from visit v where v.site_id = s.id and v.status in ('scheduled', 'in_progress')) as "nextVisitOn"
        from due join site s on s.id = due.site_id join customer c on c.id = s.customer_id
        where s.archived_at is null
        group by s.id, c.name order by min(due.due_on) nulls first, s.name limit 1000`);
      return { today: day, until, items: rows };
    });
  }

  @Staff('schedule')
  @Get('visits')
  visits(@Auth() auth: StaffAuth, @Filters(visitQuery) query: z.infer<typeof visitQuery>) {
    if (query.to < query.from || query.to > addDays(query.from, 62))
      throw invalid('Choose a range of at most two months');
    return this.db.tenant(auth.companyId, async (tx) => ({
      items: await tx
        .select({
          id: visit.id,
          siteId: visit.siteId,
          siteName: site.name,
          address: site.address,
          technicianId: visit.technicianId,
          technicianName: appUser.name,
          scheduledOn: visit.scheduledOn,
          status: visit.status,
          routeOrder: visit.routeOrder,
          fromAgreement: sql<boolean>`${visit.agreementId} is not null`,
        })
        .from(visit)
        .innerJoin(site, eq(site.id, visit.siteId))
        .leftJoin(appUser, eq(appUser.id, visit.technicianId))
        .where(
          and(
            gte(visit.scheduledOn, query.from),
            lte(visit.scheduledOn, query.to),
            query.technicianId ? eq(visit.technicianId, query.technicianId) : undefined,
            sql`${visit.status} <> 'cancelled'`,
          ),
        )
        .orderBy(asc(visit.scheduledOn), asc(visit.routeOrder), asc(site.name))
        .limit(2000),
    }));
  }

  /** Visits by status, newest first: the office's review list of submitted work. */
  @Staff('view_all_records')
  @Get('visits/list')
  visitList(@Auth() auth: StaffAuth, @Filters(submittedQuery) query: z.infer<typeof submittedQuery>) {
    const keys = keyset(visit.scheduledOn, visit.id, 'desc', query);
    return this.db.tenant(auth.companyId, async (tx) => {
      const rows = await tx
        .select({
          id: visit.id,
          siteId: visit.siteId,
          siteName: site.name,
          customerName: customer.name,
          technicianName: appUser.name,
          scheduledOn: visit.scheduledOn,
          submittedAt: visit.submittedAt,
          status: visit.status,
          inspections: sql<number>`(select count(*)::int from inspection i where i.visit_id = visit.id and i.corrects_id is null)`,
          failed: sql<number>`(select count(*)::int from inspection i where i.visit_id = visit.id and not i.passed and not exists (select 1 from inspection c where c.corrects_id = i.id))`,
          deficiencies: sql<number>`(select count(*)::int from deficiency d where d.visit_id = visit.id)`,
          reportSentAt: sql<string | null>`(select max(r.sent_at) from report r where r.visit_id = visit.id)`,
          sortKey: keys.sortKey,
        })
        .from(visit)
        .innerJoin(site, eq(site.id, visit.siteId))
        .innerJoin(customer, eq(customer.id, site.customerId))
        .leftJoin(appUser, eq(appUser.id, visit.technicianId))
        .where(
          and(
            query.status ? eq(visit.status, query.status) : undefined,
            query.siteId ? eq(visit.siteId, query.siteId) : undefined,
            keys.where,
          ),
        )
        .orderBy(...keys.orderBy)
        .limit(keys.limit);
      return keys.page(rows, (row) => row.id);
    });
  }

  private async checkTechnician(tx: Tx, id: string | null | undefined) {
    if (id)
      found(
        (
          await tx
            .select({ id: appUser.id })
            .from(appUser)
            .where(and(eq(appUser.id, id), eq(appUser.active, true)))
        )[0],
        'Technician',
      );
  }
  /** Approved work for a site rides along with the next visit there. */
  private async attachWork(tx: Tx, siteId: string, visitId: string) {
    await tx
      .update(workOrder)
      .set({ visitId, status: 'scheduled', updatedAt: new Date() })
      .where(and(eq(workOrder.siteId, siteId), eq(workOrder.status, 'to_schedule')));
  }

  @Staff('schedule')
  @Post('visits')
  async createVisit(@Auth() auth: StaffAuth, @Input(visitInput) body: z.infer<typeof visitInput>) {
    return this.db.tenant(auth.companyId, async (tx) => {
      found((await tx.select({ id: site.id }).from(site).where(eq(site.id, body.siteId)))[0], 'Site');
      await this.checkTechnician(tx, body.technicianId);
      const row = one(
        await tx
          .insert(visit)
          .values({ ...body, companyId: auth.companyId })
          .returning({ id: visit.id }),
      );
      await this.attachWork(tx, body.siteId, row.id);
      await audit(tx, auth, 'visit.created', { type: 'visit', id: row.id, after: body });
      return row;
    });
  }

  @Staff('schedule')
  @Post('visits/bulk')
  createVisits(@Auth() auth: StaffAuth, @Input(bulkVisitInput) body: z.infer<typeof bulkVisitInput>) {
    return this.db.tenant(auth.companyId, async (tx) => {
      await this.checkTechnician(tx, body.technicianId);
      const siteIds = [...new Set(body.siteIds)];
      const sites = await tx.select({ id: site.id }).from(site).where(inArray(site.id, siteIds));
      if (sites.length !== siteIds.length) throw invalid('Some of these sites no longer exist. Reload the list.');
      const rows = await tx
        .insert(visit)
        .values(
          siteIds.map((siteId) => ({
            companyId: auth.companyId,
            siteId,
            technicianId: body.technicianId,
            scheduledOn: body.scheduledOn,
          })),
        )
        .returning({ id: visit.id, siteId: visit.siteId });
      for (const row of rows) await this.attachWork(tx, row.siteId, row.id);
      await audit(tx, auth, 'visit.bulk_created', { type: 'visit', after: body });
      return { created: rows.length };
    });
  }

  @Staff('view_all_records')
  @Get('visits/:id')
  visit(@Auth() auth: StaffAuth, @Id() id: string) {
    return this.db.tenant(auth.companyId, async (tx) => {
      const [row] = await tx
        .select({
          visit,
          siteName: site.name,
          address: site.address,
          customerName: customer.name,
          technicianName: appUser.name,
        })
        .from(visit)
        .innerJoin(site, eq(site.id, visit.siteId))
        .innerJoin(customer, eq(customer.id, site.customerId))
        .leftJoin(appUser, eq(appUser.id, visit.technicianId))
        .where(eq(visit.id, id));
      const {
        visit: { companyId: _c, ...fields },
        ...rest
      } = found(row, 'Visit');
      const inspections = await tx
        .select({
          inspection,
          tagCode: unit.tagCode,
          type: unit.type,
          building: unit.building,
          floor: unit.floor,
          room: unit.room,
          spot: unit.spot,
        })
        .from(inspection)
        .innerJoin(unit, eq(unit.id, inspection.unitId))
        .where(eq(inspection.visitId, id))
        .orderBy(asc(inspection.performedAt), asc(inspection.receivedAt));
      const deficiencies = await tx
        .select({ deficiency, tagCode: unit.tagCode })
        .from(deficiency)
        .innerJoin(unit, eq(unit.id, deficiency.unitId))
        .where(eq(deficiency.visitId, id))
        .orderBy(asc(deficiency.recordedAt));
      const signatures = await tx.select().from(signature).where(eq(signature.visitId, id));
      const reports = await this.reports.latest(tx, [id]);
      const flags = await tx
        .select()
        .from(reviewFlag)
        .where(and(eq(reviewFlag.visitId, id), isNull(reviewFlag.resolvedAt)));
      const contacts = await tx.execute<{ name: string; email: string; receivesReports: boolean }>(
        sql`select name, email, receives_reports as "receivesReports" from site_contact where site_id = ${fields.siteId} order by name`,
      );
      const links = await this.files.links(tx, [
        ...signatures.map((s) => s.fileId),
        ...deficiencies.flatMap((d) => d.deficiency.photoIds),
      ]);
      return {
        ...fields,
        ...rest,
        inspections: inspections.map(({ inspection: { companyId: _c1, syncXid: _x, ...i }, ...u }) => ({
          ...i,
          ...u,
          id: i.id,
        })),
        deficiencies: deficiencies.map(({ deficiency: { companyId: _c1, syncXid: _x, ...d }, tagCode }) => ({
          ...d,
          tagCode,
          photos: d.photoIds.map((p) => links.get(p) ?? null),
        })),
        signatures: signatures.map((s) => ({
          role: s.role,
          signerName: s.signerName,
          signedAt: s.signedAt,
          image: links.get(s.fileId) ?? null,
        })),
        reports: reports.map((r) => ({
          id: r.id,
          version: r.version,
          sentTo: r.sentTo,
          sentAt: r.sentAt,
          createdAt: r.createdAt,
        })),
        flags: flags.map((f) => ({ id: f.id, detail: f.detail })),
        contacts: contacts.rows,
      };
    });
  }

  @Staff('schedule')
  @Patch('visits/:id')
  @HttpCode(204)
  async updateVisit(
    @Auth() auth: StaffAuth,
    @Id() id: string,
    @Input(visitUpdateInput) body: z.infer<typeof visitUpdateInput>,
  ) {
    await this.db.tenant(auth.companyId, async (tx) => {
      const row = found((await tx.select().from(visit).where(eq(visit.id, id)).for('update'))[0], 'Visit');
      if (row.status === 'submitted')
        throw conflict('visit_submitted', 'This visit was submitted, so it can no longer be changed.');
      if (body.status === 'cancelled' && row.status === 'in_progress')
        throw conflict('visit_started', 'The technician has already started this visit.');
      await this.checkTechnician(tx, body.technicianId);
      const change = diff(row, body);
      if (!change) return;
      await tx
        .update(visit)
        .set({ ...body, updatedAt: new Date() })
        .where(eq(visit.id, id));
      if (body.status === 'cancelled')
        await tx
          .update(workOrder)
          .set({ visitId: null, status: 'to_schedule' })
          .where(and(eq(workOrder.visitId, id), eq(workOrder.status, 'scheduled')));
      await audit(tx, auth, 'visit.updated', { type: 'visit', id, ...change });
    });
  }

  /** Puts a technician's day in a sensible driving order. Sites without coordinates go last. */
  @Staff('schedule')
  @Post('visits/suggest-route')
  @HttpCode(200)
  suggest(@Auth() auth: StaffAuth, @Input(routeInput) body: z.infer<typeof routeInput>) {
    return this.db.tenant(auth.companyId, async (tx) => {
      const rows = await tx
        .select({ id: visit.id, name: site.name, lat: site.lat, lng: site.lng })
        .from(visit)
        .innerJoin(site, eq(site.id, visit.siteId))
        .where(
          and(
            eq(visit.technicianId, body.technicianId),
            eq(visit.scheduledOn, body.date),
            sql`${visit.status} <> 'cancelled'`,
          ),
        )
        .orderBy(asc(visit.routeOrder), asc(site.name));
      const order = suggestRoute(rows);
      for (const [index, row] of order.entries())
        await tx
          .update(visit)
          .set({ routeOrder: index + 1 })
          .where(eq(visit.id, row.id));
      return { order: order.map((row) => row.id), withoutLocation: rows.filter((row) => row.lat === null).length };
    });
  }

  @Staff('schedule')
  @Get('service-agreements')
  agreements(@Auth() auth: StaffAuth) {
    return this.db.tenant(auth.companyId, async (tx) => ({
      items: await tx
        .select({
          id: serviceAgreement.id,
          siteId: serviceAgreement.siteId,
          siteName: site.name,
          customerName: customer.name,
          technicianId: serviceAgreement.technicianId,
          technicianName: appUser.name,
          frequency: serviceAgreement.frequency,
          nextVisitOn: serviceAgreement.nextVisitOn,
          notes: serviceAgreement.notes,
          active: serviceAgreement.active,
        })
        .from(serviceAgreement)
        .innerJoin(site, eq(site.id, serviceAgreement.siteId))
        .innerJoin(customer, eq(customer.id, site.customerId))
        .leftJoin(appUser, eq(appUser.id, serviceAgreement.technicianId))
        .orderBy(desc(serviceAgreement.active), asc(serviceAgreement.nextVisitOn))
        .limit(1000),
    }));
  }

  @Staff('schedule')
  @Post('service-agreements')
  createAgreement(@Auth() auth: StaffAuth, @Input(agreementInput) body: z.infer<typeof agreementInput>) {
    requirePlan(auth.plan, 'calendarAndAgreements');
    return this.db.tenant(auth.companyId, async (tx) => {
      found((await tx.select({ id: site.id }).from(site).where(eq(site.id, body.siteId)))[0], 'Site');
      await this.checkTechnician(tx, body.technicianId);
      const row = one(
        await tx
          .insert(serviceAgreement)
          .values({ ...body, companyId: auth.companyId })
          .returning({ id: serviceAgreement.id }),
      );
      await audit(tx, auth, 'agreement.created', { type: 'service_agreement', id: row.id, after: body });
      return row;
    });
  }

  @Staff('schedule')
  @Put('service-agreements/:id')
  @HttpCode(204)
  async updateAgreement(
    @Auth() auth: StaffAuth,
    @Id() id: string,
    @Input(agreementUpdate) body: z.infer<typeof agreementUpdate>,
  ) {
    if (body.active) requirePlan(auth.plan, 'calendarAndAgreements');
    await this.db.tenant(auth.companyId, async (tx) => {
      const row = found((await tx.select().from(serviceAgreement).where(eq(serviceAgreement.id, id)))[0], 'Agreement');
      await this.checkTechnician(tx, body.technicianId);
      const change = diff(row, body);
      if (!change) return;
      await tx
        .update(serviceAgreement)
        .set({ ...body, updatedAt: new Date() })
        .where(eq(serviceAgreement.id, id));
      await audit(tx, auth, 'agreement.updated', { type: 'service_agreement', id, ...change });
    });
  }

  private inspectionRows(
    tx: Tx,
    query: z.infer<typeof inspectionQuery>,
    zone: string,
    keys: ReturnType<typeof keyset> | null,
    limit: number,
  ) {
    const day = sql`(${inspection.performedAt} at time zone ${zone})::date`;
    return tx
      .select({
        id: inspection.id,
        unitId: inspection.unitId,
        visitId: inspection.visitId,
        service: inspection.service,
        passed: inspection.passed,
        items: inspection.items,
        note: inspection.note,
        performedAt: inspection.performedAt,
        receivedAt: inspection.receivedAt,
        technicianName: inspection.technicianName,
        licenseNumber: inspection.licenseNumber,
        correctsId: inspection.correctsId,
        correctionReason: inspection.correctionReason,
        correctedById: sql<string | null>`(select c.id from inspection c where c.corrects_id = ${inspection.id})`,
        tagCode: unit.tagCode,
        type: unit.type,
        serial: unit.serial,
        building: unit.building,
        floor: unit.floor,
        room: unit.room,
        spot: unit.spot,
        siteName: site.name,
        customerName: customer.name,
        sortKey: sql<string>`${inspection.performedAt}::text`,
      })
      .from(inspection)
      .innerJoin(unit, eq(unit.id, inspection.unitId))
      .innerJoin(site, eq(site.id, unit.siteId))
      .innerJoin(customer, eq(customer.id, site.customerId))
      .where(
        and(
          query.from ? sql`${day} >= ${query.from}::date` : undefined,
          query.to ? sql`${day} <= ${query.to}::date` : undefined,
          query.siteId ? eq(unit.siteId, query.siteId) : undefined,
          query.service ? eq(inspection.service, query.service) : undefined,
          query.result ? eq(inspection.passed, query.result === 'passed') : undefined,
          keys?.where,
        ),
      )
      .orderBy(desc(inspection.performedAt), desc(inspection.id))
      .limit(limit);
  }
  private async zone(tx: Tx, companyId: string) {
    return one(await tx.select({ timezone: company.timezone }).from(company).where(eq(company.id, companyId))).timezone;
  }

  @Staff('view_all_records')
  @Get('inspections')
  inspections(@Auth() auth: StaffAuth, @Filters(inspectionQuery) query: z.infer<typeof inspectionQuery>) {
    const keys = keyset(inspection.performedAt, inspection.id, 'desc', query);
    return this.db.tenant(auth.companyId, async (tx) =>
      keys.page(
        await this.inspectionRows(tx, query, await this.zone(tx, auth.companyId), keys, keys.limit),
        (row) => row.id,
      ),
    );
  }

  @Staff('view_all_records')
  @Get('exports/inspections.csv')
  async exportInspections(
    @Auth() auth: StaffAuth,
    @Filters(inspectionQuery) query: z.infer<typeof inspectionQuery>,
    @Res() res: Response,
  ) {
    const max = 100_000;
    const { rows, zone } = await this.db.tenant(auth.companyId, async (tx) => {
      const timezone = await this.zone(tx, auth.companyId);
      return { zone: timezone, rows: await this.inspectionRows(tx, query, timezone, null, max + 1) };
    });
    if (rows.length > max) throw invalid('That is more than 100,000 records. Choose a shorter date range.');
    const time = new Intl.DateTimeFormat('sv-SE', { timeZone: zone, dateStyle: 'short', timeStyle: 'medium' });
    const header = [
      'Performed',
      'Received',
      'Customer',
      'Site',
      'Tag',
      'Serial',
      'Type',
      'Building',
      'Floor',
      'Room',
      'Spot',
      'Service',
      'Result',
      'Failed items',
      'Note',
      'Technician',
      'License',
      'Record ID',
      'Corrects record',
      'Correction reason',
      'Corrected by record',
    ];
    sendCsv(
      res,
      'inspections.csv',
      toCsv(
        header,
        rows.map((r) => [
          time.format(r.performedAt),
          time.format(r.receivedAt),
          r.customerName,
          r.siteName,
          r.tagCode,
          r.serial,
          TYPE_LABELS[r.type],
          r.building,
          r.floor,
          r.room,
          r.spot,
          SERVICE_LABELS[r.service],
          r.passed ? 'Passed' : 'Failed',
          r.items
            .filter((i) => !i.passed)
            .map((i) => i.key + (i.note && `: ${i.note}`))
            .join('; '),
          r.note,
          r.technicianName,
          r.licenseNumber,
          r.id,
          r.correctsId,
          r.correctionReason,
          r.correctedById,
        ]),
      ),
    );
  }

  /** The original stays as it was. The correction is a new record that replaces it in reports and due dates. */
  @Staff('correct_inspection')
  @Post('inspections/:id/corrections')
  async correct(
    @Auth() auth: StaffAuth,
    @Id() id: string,
    @Input(correctionInput) body: z.infer<typeof correctionInput>,
  ) {
    try {
      return await this.db.tenant(auth.companyId, async (tx) => {
        const original = found((await tx.select().from(inspection).where(eq(inspection.id, id)))[0], 'Inspection');
        const known = new Set(original.items.map((item) => item.key));
        if (body.items.length !== known.size || body.items.some((item) => !known.has(item.key)))
          throw invalid('The checklist does not match the original record');
        const correctionId = crypto.randomUUID();
        const { syncXid: _x, receivedAt: _r, ...fields } = original;
        await tx.insert(inspection).values({
          ...fields,
          id: correctionId,
          technicianId: auth.id,
          technicianName: auth.name,
          items: body.items,
          passed: body.items.every((item) => item.passed),
          note: body.note,
          correctsId: id,
          correctionReason: body.reason,
        });
        await addEvent(tx, auth, original.unitId, 'corrected', new Date(), body.reason, {
          inspectionId: id,
          correctionId,
        });
        await recalculate(tx, auth.companyId, [original.unitId]);
        await audit(tx, auth, 'inspection.corrected', {
          type: 'inspection',
          id: correctionId,
          before: { id, passed: original.passed, items: original.items },
          after: body,
        });
        return { id: correctionId };
      });
    } catch (error) {
      if (isUniqueViolation(error))
        throw conflict('already_corrected', 'This record was already corrected. Correct the newest version instead.');
      throw error;
    }
  }

  @Staff('view_all_records')
  @Get('visits/:id/report-preview')
  async preview(@Auth() auth: StaffAuth, @Id() id: string, @Res() res: Response) {
    const pdf = await this.reports.preview(auth.companyId, id);
    res.type('application/pdf').setHeader('Content-Disposition', 'inline; filename="report-preview.pdf"').send(pdf);
  }

  @Staff('view_all_records')
  @Get('reports/:id/pdf')
  async reportPdf(@Auth() auth: StaffAuth, @Id() id: string, @Res() res: Response) {
    const { storageKey } = await this.db.tenant(auth.companyId, (tx) => this.reports.pdfOf(tx, id));
    res
      .type('application/pdf')
      .setHeader('Content-Disposition', 'inline; filename="inspection-report.pdf"')
      .send(await this.files.read(storageKey));
  }

  /** Sends a fresh version, so corrections made since the last one are included. */
  @Staff('send_quotes')
  @Post('visits/:id/report')
  @HttpCode(200)
  async sendReport(
    @Auth() auth: StaffAuth,
    @Id() id: string,
    @Input(sendInput) body: z.infer<typeof sendInput>,
    @Req() req: AppRequest,
  ) {
    const key = idempotencyKeyOf(req);
    return onceSlow(this.db, auth.companyId, `report:${id}`, key, () => this.reports.send(auth, id, body.to));
  }

  @Staff('view_all_records')
  @Get('review')
  review(@Auth() auth: StaffAuth) {
    return this.db.tenant(auth.companyId, async (tx) => {
      const flags = await tx
        .select({
          id: reviewFlag.id,
          kind: reviewFlag.kind,
          detail: reviewFlag.detail,
          unitId: reviewFlag.unitId,
          visitId: reviewFlag.visitId,
          createdAt: reviewFlag.createdAt,
        })
        .from(reviewFlag)
        .where(isNull(reviewFlag.resolvedAt))
        .orderBy(desc(reviewFlag.createdAt))
        .limit(200);
      const requests = await tx
        .select({
          id: serviceRequest.id,
          siteId: serviceRequest.siteId,
          siteName: site.name,
          message: serviceRequest.message,
          createdAt: serviceRequest.createdAt,
        })
        .from(serviceRequest)
        .innerJoin(site, eq(site.id, serviceRequest.siteId))
        .where(isNull(serviceRequest.resolvedAt))
        .orderBy(desc(serviceRequest.createdAt))
        .limit(200);
      const work = await tx.execute(sql`
        select w.id, w.site_id as "siteId", s.name as "siteName", l.description, l.quantity, q.number as "quoteNumber"
        from work_order w join site s on s.id = w.site_id join quote_line l on l.id = w.quote_line_id join quote q on q.id = l.quote_id
        where w.status = 'to_schedule' order by w.created_at limit 200`);
      return { flags, requests, work: work.rows };
    });
  }

  @Staff('view_all_records')
  @Post('review/:id/resolve')
  @HttpCode(204)
  async resolve(@Auth() auth: StaffAuth, @Id() id: string) {
    await this.db.tenant(auth.companyId, async (tx) => {
      const flags = await tx
        .update(reviewFlag)
        .set({ resolvedAt: new Date(), resolvedBy: auth.name })
        .where(eq(reviewFlag.id, id))
        .returning({ id: reviewFlag.id });
      const requests = await tx
        .update(serviceRequest)
        .set({ resolvedAt: new Date() })
        .where(eq(serviceRequest.id, id))
        .returning({ id: serviceRequest.id });
      found(flags[0] ?? requests[0], 'Item');
      await audit(tx, auth, 'review.resolved', { type: flags.length ? 'review_flag' : 'service_request', id });
    });
  }

  @Staff('view_all_records')
  @Get('visits/:id/reports')
  reportsOf(@Auth() auth: StaffAuth, @Id() id: string) {
    return this.db.tenant(auth.companyId, async (tx) => ({
      items: await tx
        .select({ id: report.id, version: report.version, sentTo: report.sentTo, sentAt: report.sentAt })
        .from(report)
        .where(eq(report.visitId, id))
        .orderBy(desc(report.version)),
    }));
  }

  /** Units due on a site, for the visit planner. */
  @Staff('schedule')
  @Get('sites/:id/due')
  siteDue(@Auth() auth: StaffAuth, @Id() id: string) {
    return this.db.tenant(auth.companyId, async (tx) => {
      const day = await today(tx, auth.companyId);
      return {
        items: await tx
          .select({
            id: unit.id,
            tagCode: unit.tagCode,
            due: unitDueStatus(day),
            service: serviceDue.service,
            dueOn: serviceDue.dueOn,
          })
          .from(serviceDue)
          .innerJoin(unit, eq(unit.id, serviceDue.unitId))
          .where(eq(unit.siteId, id))
          .orderBy(asc(serviceDue.dueOn))
          .limit(5000),
      };
    });
  }
}
