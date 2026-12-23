import { Inject, Injectable } from '@nestjs/common';
import {
  addDays,
  APP_NAME,
  DEFICIENCY_LABELS,
  formatMoney,
  PLAN_LIMITS,
  quoteOutcome,
  quoteTotal,
  type quoteInput,
} from '@fip/core';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { audit, type Actor } from '../common/audit';
import { randomToken, sha256 } from '../common/crypto';
import { conflict, found, invalid, Problem } from '../common/errors';
import { CONFIG, type Config } from '../config';
import { Db, one, type Tx } from '../db/db';
import { appUser, company, customer, deficiency, priceItem, quote, quoteLine, site, workOrder } from '../db/schema';
import { FileService } from '../files/file.service';
import { JobQueue } from '../jobs/queue';
import { today } from '../register/units';
import { escapeHtml } from '../reports/html';
import { PdfRenderer } from '../reports/pdf';
import { ReportService } from '../reports/report.service';
import { quoteDocument, type QuoteDocument } from '../reports/templates';

type QuoteInput = z.infer<typeof quoteInput>;
const longDate = (date: string) =>
  new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));

@Injectable()
export class QuoteService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(FileService) private readonly files: FileService,
    @Inject(PdfRenderer) private readonly pdf: PdfRenderer,
    @Inject(ReportService) private readonly reports: ReportService,
    @Inject(JobQueue) private readonly jobs: JobQueue,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  private async checkLines(tx: Tx, siteId: string, lines: QuoteInput['lines'], quoteId?: string) {
    const deficiencyIds = [...new Set(lines.map((l) => l.deficiencyId).filter((id) => id !== null))];
    if (deficiencyIds.length) {
      const { rows } = await tx.execute<{ id: string; site_id: string; status: string; other: number | null }>(sql`
        select d.id, u.site_id, d.status,
          (select q.number from quote_line l join quote q on q.id = l.quote_id
           where l.deficiency_id = d.id and q.status in ('sent', 'approved', 'partially_approved') and l.approved is distinct from false
             and q.id is distinct from ${quoteId ?? null}::uuid limit 1) as other
        from deficiency d join unit u on u.id = d.unit_id where d.id in ${deficiencyIds}`);
      if (rows.length !== deficiencyIds.length || rows.some((r) => r.site_id !== siteId))
        throw invalid('Every deficiency must belong to the site of the quote');
      if (rows.some((r) => r.status === 'fixed'))
        throw conflict('already_fixed', 'One of these deficiencies has been fixed. Reload the page.');
      const quoted = rows.find((r) => r.other !== null);
      if (quoted) throw conflict('already_quoted', `One of these deficiencies is already on quote ${quoted.other}.`);
    }
    const itemIds = [...new Set(lines.map((l) => l.priceItemId).filter((id) => id !== null))];
    if (
      itemIds.length &&
      (await tx.select({ id: priceItem.id }).from(priceItem).where(inArray(priceItem.id, itemIds))).length !==
        itemIds.length
    )
      throw invalid('A price list item no longer exists');
  }

  async create(actor: Actor, input: QuoteInput): Promise<{ id: string; number: number }> {
    return this.db.tenant(actor.companyId, async (tx) => {
      found((await tx.select({ id: site.id }).from(site).where(eq(site.id, input.siteId)))[0], 'Site');
      await this.checkLines(tx, input.siteId, input.lines);
      const { number } = one(
        await tx
          .update(company)
          .set({ nextQuoteNumber: sql`${company.nextQuoteNumber} + 1` })
          .where(eq(company.id, actor.companyId))
          .returning({ number: sql<number>`${company.nextQuoteNumber} - 1` }),
      );
      const row = one(
        await tx
          .insert(quote)
          .values({
            companyId: actor.companyId,
            siteId: input.siteId,
            number,
            totalCents: quoteTotal(input.lines),
            note: input.note,
            validDays: input.validDays,
          })
          .returning({ id: quote.id }),
      );
      await this.insertLines(tx, actor.companyId, row.id, input.lines);
      await audit(tx, actor, 'quote.created', { type: 'quote', id: row.id, after: { number, ...input } });
      return { id: row.id, number };
    });
  }

  private async insertLines(tx: Tx, companyId: string, quoteId: string, lines: QuoteInput['lines']) {
    await tx.insert(quoteLine).values(lines.map((line, position) => ({ ...line, companyId, quoteId, position })));
  }

  async update(actor: Actor, id: string, input: QuoteInput): Promise<void> {
    await this.db.tenant(actor.companyId, async (tx) => {
      const row = found((await tx.select().from(quote).where(eq(quote.id, id)).for('update'))[0], 'Quote');
      if (row.status !== 'draft')
        throw conflict('quote_sent', 'Only a draft can be edited. Create a new quote instead.');
      if (row.siteId !== input.siteId) throw invalid('A quote stays with its site');
      await this.checkLines(tx, input.siteId, input.lines, id);
      await tx.delete(quoteLine).where(eq(quoteLine.quoteId, id));
      await this.insertLines(tx, actor.companyId, id, input.lines);
      await tx
        .update(quote)
        .set({
          note: input.note,
          validDays: input.validDays,
          totalCents: quoteTotal(input.lines),
          updatedAt: new Date(),
        })
        .where(eq(quote.id, id));
      await audit(tx, actor, 'quote.updated', { type: 'quote', id, after: input });
    });
  }

  /** Marks the lines' deficiencies as quoted, makes a new link and emails the PDF. */
  async send(actor: Actor, id: string, to: string[]): Promise<{ expiresOn: string }> {
    const token = randomToken();
    const { document, online, expiresOn } = await this.db.tenant(actor.companyId, async (tx) => {
      const row = found((await tx.select().from(quote).where(eq(quote.id, id)).for('update'))[0], 'Quote');
      if (row.status !== 'draft' && row.status !== 'sent')
        throw conflict('quote_closed', 'This quote is closed. Create a new one.');
      const lines = await tx.select().from(quoteLine).where(eq(quoteLine.quoteId, id)).orderBy(asc(quoteLine.position));
      await this.checkLines(tx, row.siteId, lines, id);
      const day = await today(tx, actor.companyId);
      const expires = addDays(day, row.validDays);
      const { plan } = one(
        await tx.select({ plan: company.plan }).from(company).where(eq(company.id, actor.companyId)),
      );
      const approval = PLAN_LIMITS[plan].portalQuoteApproval;
      await tx
        .update(quote)
        .set({
          status: 'sent',
          sentTo: to,
          sentAt: new Date(),
          expiresOn: expires,
          expiryReminderAt: null,
          linkHash: approval ? sha256(token) : null,
          updatedAt: new Date(),
        })
        .where(eq(quote.id, id));
      const deficiencyIds = lines.map((l) => l.deficiencyId).filter((d) => d !== null);
      if (deficiencyIds.length)
        await tx
          .update(deficiency)
          .set({ status: 'quoted', updatedAt: new Date() })
          .where(and(inArray(deficiency.id, deficiencyIds), eq(deficiency.status, 'open')));
      await audit(tx, actor, 'quote.sent', { type: 'quote', id, after: { to, expiresOn: expires } });
      return { document: await this.collect(tx, actor.companyId, id), online: approval, expiresOn: expires };
    });
    const pdf = await this.pdf.render(quoteDocument(document), {
      footer: escapeHtml(`${document.brand.name} · Quote ${document.number}`),
    });
    const file = await this.db.tenant(actor.companyId, (tx) => this.files.save(tx, actor.companyId, 'quote', pdf));
    await this.jobs.mail({
      to,
      subject: `Quote ${document.number} from ${document.brand.name}: ${document.site.name}`,
      lines: [
        `${document.brand.name} has prepared a quote for work on the fire extinguishers at ${document.site.name}.`,
        `Total: ${formatMoney(quoteTotal(document.lines), document.currency)}. It is valid until ${longDate(expiresOn)}.`,
        online
          ? 'You can approve all of it, or only some lines, online. No account is needed.'
          : `To go ahead, reply to ${document.brand.name}${document.brand.phone ? ` or call ${document.brand.phone}` : ''}.`,
      ],
      action: online ? { label: 'Review the quote', url: `${this.config.WEB_URL}/quote#${token}` } : undefined,
      footer: `Sent by ${document.brand.name} with ${APP_NAME}`,
      attachments: [{ filename: `quote-${document.number}.pdf`, storageKey: file.storageKey }],
    });
    return { expiresOn };
  }

  async preview(companyId: string, id: string): Promise<Buffer> {
    return this.pdf.render(quoteDocument(await this.db.tenant(companyId, (tx) => this.collect(tx, companyId, id))), {
      footer: 'Preview',
    });
  }

  private async collect(tx: Tx, companyId: string, id: string): Promise<QuoteDocument> {
    const { timezone: _t, ...brand } = await this.reports.brand(tx, companyId);
    const [row] = await tx
      .select({ quote, site, customerName: customer.name })
      .from(quote)
      .innerJoin(site, eq(site.id, quote.siteId))
      .innerJoin(customer, eq(customer.id, site.customerId))
      .where(eq(quote.id, id));
    const head = found(row, 'Quote');
    const lines = await this.lines(tx, id);
    const images = await this.files.inline(
      tx,
      lines.flatMap((l) => l.photoIds),
    );
    const day = await today(tx, companyId);
    return {
      brand,
      number: head.quote.number,
      date: longDate(day),
      expiresOn: longDate(head.quote.expiresOn ?? addDays(day, head.quote.validDays)),
      site: { name: head.site.name, address: head.site.address, customer: head.customerName },
      currency: head.quote.currency,
      note: head.quote.note,
      lines: lines.map((l) => ({ ...l, photos: l.photoIds.map((p) => images.get(p)).filter((p) => p !== undefined) })),
    };
  }

  async lines(tx: Tx, quoteId: string) {
    const rows = await tx
      .select({
        line: quoteLine,
        type: deficiency.type,
        note: deficiency.note,
        photoIds: deficiency.photoIds,
        tagCode: sql<string | null>`(select u.tag_code from unit u where u.id = ${deficiency.unitId})`,
      })
      .from(quoteLine)
      .leftJoin(deficiency, eq(deficiency.id, quoteLine.deficiencyId))
      .where(eq(quoteLine.quoteId, quoteId))
      .orderBy(asc(quoteLine.position));
    return rows.map(({ line, type, note, photoIds, tagCode }) => ({
      id: line.id,
      deficiencyId: line.deficiencyId,
      priceItemId: line.priceItemId,
      description: line.description,
      quantity: line.quantity,
      unitPriceCents: line.unitPriceCents,
      approved: line.approved,
      problem: type ? [tagCode && `Tag ${tagCode}`, DEFICIENCY_LABELS[type], note].filter(Boolean).join('. ') : '',
      photoIds: photoIds ?? [],
    }));
  }

  /** Finds a quote by its emailed link. Wrong, replaced and expired links all look the same. */
  async byLink(token: string): Promise<{ companyId: string; id: string }> {
    const [row] = await this.db.system((tx) =>
      tx
        .select({ id: quote.id, companyId: quote.companyId, expiresOn: quote.expiresOn })
        .from(quote)
        .where(eq(quote.linkHash, sha256(token))),
    );
    // The link keeps showing the decision for a while after the quote is closed.
    if (!row || !row.expiresOn || addDays(row.expiresOn, 30) < new Date().toISOString().slice(0, 10))
      throw new Problem(410, 'link_expired', 'This link is no longer valid. Ask the company for a new one.');
    return row;
  }

  /** What the building contact sees. */
  async forContact(companyId: string, id: string) {
    return this.db.tenant(companyId, async (tx) => {
      const [row] = await tx
        .select({
          quote,
          siteName: site.name,
          address: site.address,
          company: { name: company.name, phone: company.phone, email: company.email, brandColor: company.brandColor },
        })
        .from(quote)
        .innerJoin(site, eq(site.id, quote.siteId))
        .innerJoin(company, eq(company.id, quote.companyId))
        .where(eq(quote.id, id));
      const head = found(row, 'Quote');
      if (head.quote.status === 'draft') throw conflict('not_sent', 'This quote is being updated');
      const lines = await this.lines(tx, id);
      const links = await this.files.links(
        tx,
        lines.flatMap((l) => l.photoIds),
      );
      const open = head.quote.status === 'sent' && head.quote.expiresOn! >= (await today(tx, companyId));
      const q = head.quote;
      return {
        id: q.id,
        number: q.number,
        status: q.status === 'sent' && !open ? 'expired' : q.status,
        open,
        siteName: head.siteName,
        address: head.address,
        company: head.company,
        currency: q.currency,
        totalCents: q.totalCents,
        note: q.note,
        expiresOn: q.expiresOn,
        decidedBy: q.decidedBy,
        decidedAt: q.decidedAt,
        lines: lines.map(({ photoIds, ...line }) => ({
          ...line,
          photos: photoIds.map((p) => links.get(p)).filter((p) => p !== undefined),
        })),
      };
    });
  }

  private async openForDecision(tx: Tx, companyId: string, id: string) {
    const row = found((await tx.select().from(quote).where(eq(quote.id, id)).for('update'))[0], 'Quote');
    if (row.status !== 'sent') throw conflict('quote_closed', 'This quote has already been answered or replaced.');
    if (row.expiresOn! < (await today(tx, companyId)))
      throw conflict('quote_expired', 'This quote has expired. Ask the company for a new one.');
    const { plan } = one(await tx.select({ plan: company.plan }).from(company).where(eq(company.id, companyId)));
    if (!PLAN_LIMITS[plan].portalQuoteApproval)
      throw conflict('not_online', 'This quote cannot be approved online. Contact the company.');
    return row;
  }

  /** Records who approved which lines, when and from where, and turns approved lines into work to schedule. */
  async approve(
    tx: Tx,
    companyId: string,
    id: string,
    input: { approvedLineIds: string[]; signerName: string },
    ip: string,
  ) {
    const row = await this.openForDecision(tx, companyId, id);
    const lines = await tx.select().from(quoteLine).where(eq(quoteLine.quoteId, id));
    const chosen = new Set(input.approvedLineIds);
    if ([...chosen].some((lineId) => !lines.some((l) => l.id === lineId)))
      throw invalid('That line is not on this quote');
    const decided = lines.map((l) => ({ ...l, approved: chosen.has(l.id) }));
    const status = quoteOutcome(decided);
    await tx
      .update(quote)
      .set({ status, decidedBy: input.signerName, decidedAt: new Date(), decisionIp: ip, updatedAt: new Date() })
      .where(eq(quote.id, id));
    for (const approved of [true, false]) {
      const group = decided.filter((l) => l.approved === approved);
      if (group.length === 0) continue;
      await tx
        .update(quoteLine)
        .set({ approved })
        .where(
          inArray(
            quoteLine.id,
            group.map((l) => l.id),
          ),
        );
      const ids = group.map((l) => l.deficiencyId).filter((d) => d !== null);
      if (ids.length)
        await tx
          .update(deficiency)
          .set({ status: approved ? 'approved' : 'open', updatedAt: new Date() })
          .where(and(inArray(deficiency.id, ids), sql`${deficiency.status} <> 'fixed'`));
      if (approved)
        await tx.insert(workOrder).values(group.map((l) => ({ companyId, quoteLineId: l.id, siteId: row.siteId })));
    }
    await audit(tx, { companyId, id: null, name: `${input.signerName} (customer)`, ip }, 'quote.approved', {
      type: 'quote',
      id,
      after: { status, approvedLineIds: [...chosen] },
    });
    const approvedCents = quoteTotal(decided.filter((l) => l.approved));
    return {
      status,
      approvedCents,
      notify: () =>
        this.notifyOffice(
          companyId,
          row.number,
          id,
          `${input.signerName} approved ${status === 'approved' ? 'all of it' : 'part of it'}: ${formatMoney(approvedCents, row.currency)}. The work is ready to schedule.`,
        ),
    };
  }

  async decline(tx: Tx, companyId: string, id: string, input: { reason: string; signerName: string }, ip: string) {
    const row = await this.openForDecision(tx, companyId, id);
    await tx
      .update(quote)
      .set({
        status: 'declined',
        declineReason: input.reason,
        decidedBy: input.signerName,
        decidedAt: new Date(),
        decisionIp: ip,
        updatedAt: new Date(),
      })
      .where(eq(quote.id, id));
    await tx.update(quoteLine).set({ approved: false }).where(eq(quoteLine.quoteId, id));
    await this.reopen(tx, id);
    await audit(tx, { companyId, id: null, name: `${input.signerName} (customer)`, ip }, 'quote.declined', {
      type: 'quote',
      id,
      after: { reason: input.reason },
    });
    return {
      status: 'declined' as const,
      notify: () =>
        this.notifyOffice(companyId, row.number, id, `${input.signerName} declined it. Reason: ${input.reason}`),
    };
  }

  /** Deficiencies go back to open, because the problem on site is still there. */
  async reopen(tx: Tx, quoteId: string) {
    await tx.execute(
      sql`update deficiency d set status = 'open', updated_at = now() from quote_line l where l.quote_id = ${quoteId} and l.deficiency_id = d.id and d.status = 'quoted'`,
    );
  }

  private async notifyOffice(companyId: string, number: number, id: string, text: string) {
    const users = await this.db.tenant(companyId, (tx) =>
      tx
        .select({ email: appUser.email })
        .from(appUser)
        .where(
          and(
            eq(appUser.active, true),
            inArray(appUser.role, ['owner', 'office']),
            sql`${appUser.passwordHash} is not null`,
          ),
        ),
    );
    await this.jobs.mail({
      to: users.map((u) => u.email),
      subject: `Quote ${number} was answered`,
      lines: [text],
      action: { label: 'Open the quote', url: `${this.config.WEB_URL}/app/quotes/${id}` },
    });
  }
}
