import { Inject, Injectable } from '@nestjs/common';
import { APP_NAME, PLAN_LIMITS } from '@fip/core';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { audit, type Actor } from '../common/audit';
import { conflict, found } from '../common/errors';
import { Db, one, type Tx } from '../db/db';
import {
  company,
  customer,
  deficiency,
  file,
  inspection,
  report,
  signature,
  site,
  siteContact,
  unit,
  visit,
} from '../db/schema';
import { FileService } from '../files/file.service';
import { JobQueue } from '../jobs/queue';
import { describePlace } from '../register/units';
import { escapeHtml } from './html';
import { PdfRenderer } from './pdf';
import { visitReport, type Brand, type VisitReport } from './templates';

/** How long a report waits for photos that are still on the phone. After that it goes out marked "photo pending". */
const PHOTO_WAIT_MINUTES = 60;

@Injectable()
export class ReportService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(FileService) private readonly files: FileService,
    @Inject(PdfRenderer) private readonly pdf: PdfRenderer,
    @Inject(JobQueue) private readonly jobs: JobQueue,
  ) {}

  request(companyId: string, visitId: string) {
    return this.jobs.add('visit-report', { companyId, visitId });
  }

  /** A late photo may be the last thing a submitted visit was waiting for. */
  async requestForFile(companyId: string, fileId: string) {
    const visits = await this.db.tenant(companyId, async (tx) => {
      const signed = await tx.select({ id: signature.visitId }).from(signature).where(eq(signature.fileId, fileId));
      const photographed = await tx
        .select({ id: deficiency.visitId })
        .from(deficiency)
        .where(sql`${fileId}::uuid = any(${deficiency.photoIds})`);
      return new Set([...signed, ...photographed].map((row) => row.id).filter((id) => id !== null));
    });
    for (const visitId of visits) await this.request(companyId, visitId);
  }

  async brand(tx: Tx, companyId: string): Promise<Brand & { timezone: string }> {
    const row = one(await tx.select().from(company).where(eq(company.id, companyId)));
    const custom = PLAN_LIMITS[row.plan].customBranding;
    return {
      name: row.name,
      address: row.address,
      phone: row.phone,
      email: row.email,
      licenseNumbers: row.licenseNumbers,
      color: custom ? row.brandColor : '#9f2d20',
      logo:
        custom && row.logoFileId ? ((await this.files.inline(tx, [row.logoFileId])).get(row.logoFileId) ?? null) : null,
      timezone: row.timezone,
    };
  }

  /** The first report for a submitted visit: made once, and emailed to the site's report contacts. */
  async runAutomatic(companyId: string, visitId: string): Promise<'sent' | 'waiting' | 'skipped'> {
    const state = await this.db.tenant(companyId, async (tx) => {
      const [row] = await tx.select().from(visit).where(eq(visit.id, visitId));
      if (!row || row.status !== 'submitted' || !row.submittedAt) return 'skipped';
      if ((await tx.select({ id: report.id }).from(report).where(eq(report.visitId, visitId)).limit(1)).length)
        return 'skipped';
      const waited = Date.now() - row.submittedAt.getTime() > PHOTO_WAIT_MINUTES * 60_000;
      return !waited && (await this.pendingFiles(tx, visitId)) > 0 ? 'waiting' : 'ready';
    });
    if (state !== 'ready') return state;
    await this.send({ companyId, id: null, name: 'System' }, visitId, null, true);
    return 'sent';
  }

  private async pendingFiles(tx: Tx, visitId: string): Promise<number> {
    const { rows } = await tx.execute<{ n: number }>(sql`
      select count(*)::int as n from file f where f.status = 'pending' and (
        f.id in (select s.file_id from signature s where s.visit_id = ${visitId})
        or f.id in (select unnest(d.photo_ids) from deficiency d where d.visit_id = ${visitId}))`);
    return rows[0]!.n;
  }

  /** Builds a new version of the report and emails it. `to` null means the site's report contacts. */
  async send(
    actor: Actor,
    visitId: string,
    to: string[] | null,
    onlyIfFirst = false,
  ): Promise<{ version: number; sentTo: string[] }> {
    const document = await this.db.tenant(actor.companyId, (tx) => this.collect(tx, actor.companyId, visitId), {
      snapshot: true,
    });
    const pdf = await this.pdf.render(visitReport(document.report), {
      footer: escapeHtml(`${document.report.brand.name} · ${document.report.site.name} · ${document.report.date}`),
    });
    const saved = await this.db.tenant(actor.companyId, async (tx) => {
      // The visit row is the lock: two workers cannot both create version 1.
      await tx.select({ id: visit.id }).from(visit).where(eq(visit.id, visitId)).for('update');
      const [last] = await tx
        .select({ version: report.version })
        .from(report)
        .where(eq(report.visitId, visitId))
        .orderBy(desc(report.version))
        .limit(1);
      if (last && onlyIfFirst) return null;
      const recipients = to ?? document.contacts;
      const version = (last?.version ?? 0) + 1;
      const stored = await this.files.save(tx, actor.companyId, 'report', pdf);
      await tx.insert(report).values({
        companyId: actor.companyId,
        visitId,
        version,
        fileId: stored.id,
        sentTo: recipients,
        sentAt: recipients.length ? new Date() : null,
      });
      await audit(tx, actor, 'report.sent', { type: 'visit', id: visitId, after: { version, to: recipients } });
      return { version, recipients, storageKey: stored.storageKey };
    });
    if (!saved) return { version: 1, sentTo: [] };
    await this.jobs.mail({
      to: saved.recipients,
      subject: `Inspection report: ${document.report.site.name}, ${document.report.date}`,
      lines: [
        `${document.report.brand.name} inspected the fire extinguishers at ${document.report.site.name} on ${document.report.date}.`,
        document.report.deficiencies.some((d) => !d.fixed)
          ? 'Some items need attention. They are listed in the attached report.'
          : 'The report is attached.',
      ],
      footer: `Sent by ${document.report.brand.name} with ${APP_NAME}`,
      attachments: [{ filename: `inspection-report-${document.isoDate}.pdf`, storageKey: saved.storageKey }],
    });
    return { version: saved.version, sentTo: saved.recipients };
  }

  async preview(companyId: string, visitId: string): Promise<Buffer> {
    const { report: document } = await this.db.tenant(companyId, (tx) => this.collect(tx, companyId, visitId));
    return this.pdf.render(visitReport(document), { footer: 'Preview' });
  }

  async pdfOf(tx: Tx, reportId: string): Promise<{ storageKey: string; visitId: string; siteId: string }> {
    const [row] = await tx
      .select({ storageKey: file.storageKey, visitId: report.visitId, siteId: visit.siteId })
      .from(report)
      .innerJoin(file, eq(file.id, report.fileId))
      .innerJoin(visit, eq(visit.id, report.visitId))
      .where(eq(report.id, reportId));
    return found(row, 'Report');
  }

  private async collect(
    tx: Tx,
    companyId: string,
    visitId: string,
  ): Promise<{ report: VisitReport; contacts: string[]; isoDate: string }> {
    const { timezone, ...brand } = await this.brand(tx, companyId);
    const [head] = await tx
      .select({ visit, site, customerName: customer.name })
      .from(visit)
      .innerJoin(site, eq(site.id, visit.siteId))
      .innerJoin(customer, eq(customer.id, site.customerId))
      .where(eq(visit.id, visitId));
    const row = found(head, 'Visit');
    if (row.visit.status !== 'submitted')
      throw conflict('not_submitted', 'The technician has not submitted this visit yet');
    const format = (options: Intl.DateTimeFormatOptions) => (at: Date) =>
      new Intl.DateTimeFormat('en-US', { timeZone: timezone, ...options }).format(at);
    const time = format({ hour: 'numeric', minute: '2-digit' });
    const dateTime = format({ dateStyle: 'medium', timeStyle: 'short' });
    const doneAt = row.visit.checkedInAt ?? row.visit.submittedAt!;

    const all = await tx
      .select({ inspection, unit })
      .from(inspection)
      .innerJoin(unit, eq(unit.id, inspection.unitId))
      .where(eq(inspection.visitId, visitId))
      .orderBy(asc(inspection.performedAt), asc(inspection.id));
    const byId = new Map(all.map((r) => [r.inspection.id, r.inspection]));
    const superseded = new Set(all.map((r) => r.inspection.correctsId));
    const defects = await tx
      .select({ deficiency, unit })
      .from(deficiency)
      .innerJoin(unit, eq(unit.id, deficiency.unitId))
      .where(eq(deficiency.visitId, visitId))
      .orderBy(asc(deficiency.recordedAt));
    const signatures = await tx
      .select()
      .from(signature)
      .where(eq(signature.visitId, visitId))
      .orderBy(asc(signature.signedAt));
    const inspectedUnits = new Set(all.map((r) => r.inspection.unitId));
    const others = await tx
      .select()
      .from(unit)
      .where(and(eq(unit.siteId, row.site.id), eq(unit.status, 'in_service')))
      .orderBy(asc(unit.building), asc(unit.floor), asc(unit.room));
    const images = await this.files.inline(tx, [
      ...signatures.map((s) => s.fileId),
      ...defects.flatMap((d) => d.deficiency.photoIds),
    ]);
    const contacts = await tx
      .select({ email: siteContact.email })
      .from(siteContact)
      .where(and(eq(siteContact.siteId, row.site.id), eq(siteContact.receivesReports, true)));
    const last = <T>(items: T[]) => items.at(-1);
    const technicianSignature = last(signatures.filter((s) => s.role === 'technician'));
    const customerSignature = last(signatures.filter((s) => s.role === 'customer'));
    const lead = all[0]?.inspection;
    const [assigned] = row.visit.submittedById
      ? (
          await tx.execute<{ name: string; license_number: string }>(
            sql`select name, license_number from app_user where id = ${row.visit.submittedById}`,
          )
        ).rows
      : [];

    return {
      contacts: contacts.map((c) => c.email),
      isoDate: new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(doneAt),
      report: {
        brand,
        site: { name: row.site.name, address: row.site.address, customer: row.customerName },
        date: format({ dateStyle: 'long' })(doneAt),
        technician: {
          name: lead?.technicianName ?? assigned?.name ?? '',
          license: technicianSignature?.licenseNumber || lead?.licenseNumber || assigned?.license_number || '',
        },
        checkedIn: row.visit.checkedInAt && time(row.visit.checkedInAt),
        checkedOut: row.visit.checkedOutAt && time(row.visit.checkedOutAt),
        notes: row.visit.notes,
        inspections: all
          .filter((r) => !superseded.has(r.inspection.id))
          .map(({ inspection: i, unit: u }) => {
            const original = i.correctsId ? byId.get(i.correctsId) : undefined;
            return {
              tag: u.tagCode ?? 'No tag',
              type: u.type,
              place: describePlace(u),
              service: i.service,
              passed: i.passed,
              failedItems: i.items.filter((item) => !item.passed),
              note: i.note,
              time: time(i.performedAt),
              corrected: original
                ? {
                    by: i.technicianName,
                    reason: i.correctionReason ?? '',
                    original: original.passed ? 'passed' : 'failed',
                  }
                : null,
            };
          }),
        deficiencies: defects.map(({ deficiency: d, unit: u }) => ({
          tag: u.tagCode ?? 'No tag',
          place: describePlace(u),
          type: d.type,
          severity: d.severity,
          note: d.note,
          fixed: d.fixedAt
            ? [d.fixNote, ...d.parts.map((p) => `${p.quantity} × ${p.name}`)].filter(Boolean).join(', ') || 'on site'
            : null,
          photos: d.photoIds.map((id) => images.get(id) ?? null),
        })),
        notInspected: others
          .filter((u) => !inspectedUnits.has(u.id))
          .map((u) => ({ tag: u.tagCode ?? 'No tag', place: describePlace(u), type: u.type })),
        signatures: [technicianSignature, customerSignature]
          .filter((s) => s !== undefined)
          .map((s) => ({
            role: s.role,
            name: s.signerName,
            license: s.licenseNumber,
            image: images.get(s.fileId) ?? null,
            time: dateTime(s.signedAt),
          })),
      },
    };
  }

  /** Submitted visits without a report, in case a job was lost between the database and the queue. */
  async sweep(): Promise<number> {
    const rows = await this.db.system((tx) =>
      tx
        .select({ companyId: visit.companyId, visitId: visit.id })
        .from(visit)
        .leftJoin(report, eq(report.visitId, visit.id))
        .where(and(eq(visit.status, 'submitted'), isNull(report.id)))
        .limit(200),
    );
    for (const row of rows) await this.request(row.companyId, row.visitId);
    return rows.length;
  }

  latest(tx: Tx, visitIds: string[]) {
    return visitIds.length
      ? tx.select().from(report).where(inArray(report.visitId, visitIds)).orderBy(desc(report.version))
      : Promise.resolve([]);
  }
}
