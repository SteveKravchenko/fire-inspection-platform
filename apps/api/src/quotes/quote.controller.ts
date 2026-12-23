import { Controller, Get, HttpCode, Inject, Post, Put, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { DEFICIENCY_STATUSES, QUOTE_STATUSES, quoteInput, sendInput, suggestPriceItem, uuid } from '@fip/core';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { Response } from 'express';
import { z } from 'zod';
import { Auth, Staff, type AppRequest, type StaffAuth } from '../common/auth';
import { found } from '../common/errors';
import { idempotencyKeyOf, onceSlow } from '../common/idempotency';
import { keyset, pageQuery } from '../common/page';
import { Filters, Id, Input } from '../common/zod';
import { Db } from '../db/db';
import { customer, deficiency, priceItem, quote, site, siteContact, unit } from '../db/schema';
import { FileService } from '../files/file.service';
import { QuoteService } from './quote.service';

const deficiencyQuery = pageQuery.extend({
  status: z.enum([...DEFICIENCY_STATUSES, 'unfixed']).optional(),
  siteId: uuid.optional(),
});
const quoteQuery = pageQuery.extend({ status: z.enum(QUOTE_STATUSES).optional(), siteId: uuid.optional() });

@ApiTags('Deficiencies and quotes')
@Controller()
export class QuoteController {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(FileService) private readonly files: FileService,
    @Inject(QuoteService) private readonly quotes: QuoteService,
  ) {}

  @Staff('view_all_records')
  @Get('deficiencies')
  deficiencies(@Auth() auth: StaffAuth, @Filters(deficiencyQuery) query: z.infer<typeof deficiencyQuery>) {
    const keys = keyset(deficiency.recordedAt, deficiency.id, 'desc', query);
    return this.db.tenant(auth.companyId, async (tx) => {
      const rows = await tx
        .select({
          id: deficiency.id,
          unitId: deficiency.unitId,
          visitId: deficiency.visitId,
          type: deficiency.type,
          severity: deficiency.severity,
          note: deficiency.note,
          status: deficiency.status,
          recordedAt: deficiency.recordedAt,
          recordedBy: deficiency.recordedBy,
          fixedAt: deficiency.fixedAt,
          photoIds: deficiency.photoIds,
          tagCode: unit.tagCode,
          building: unit.building,
          floor: unit.floor,
          room: unit.room,
          spot: unit.spot,
          siteId: site.id,
          siteName: site.name,
          customerName: customer.name,
          sortKey: keys.sortKey,
        })
        .from(deficiency)
        .innerJoin(unit, eq(unit.id, deficiency.unitId))
        .innerJoin(site, eq(site.id, unit.siteId))
        .innerJoin(customer, eq(customer.id, site.customerId))
        .where(
          and(
            query.status === 'unfixed'
              ? sql`${deficiency.status} <> 'fixed'`
              : query.status
                ? eq(deficiency.status, query.status)
                : undefined,
            query.siteId ? eq(unit.siteId, query.siteId) : undefined,
            keys.where,
          ),
        )
        .orderBy(...keys.orderBy)
        .limit(keys.limit);
      const page = keys.page(rows, (row) => row.id);
      const links = await this.files.links(
        tx,
        page.items.flatMap((row) => row.photoIds),
      );
      return {
        ...page,
        items: page.items.map(({ photoIds, ...row }) => ({
          ...row,
          photos: photoIds.map((p) => links.get(p) ?? null),
        })),
      };
    });
  }

  /** A starting point for the quote builder: open deficiencies with a price list item that seems to fit. */
  @Staff('draft_quotes')
  @Get('sites/:id/quote-suggestion')
  suggestion(@Auth() auth: StaffAuth, @Id() id: string) {
    return this.db.tenant(auth.companyId, async (tx) => {
      const [head] = await tx
        .select({ siteName: site.name, customerName: customer.name, billingEmail: customer.billingEmail })
        .from(site)
        .innerJoin(customer, eq(customer.id, site.customerId))
        .where(eq(site.id, id));
      const { siteName, customerName, billingEmail } = found(head, 'Site');
      const items = await tx.select().from(priceItem).where(eq(priceItem.active, true)).orderBy(asc(priceItem.name));
      const open = await tx
        .select({
          id: deficiency.id,
          type: deficiency.type,
          note: deficiency.note,
          severity: deficiency.severity,
          tagCode: unit.tagCode,
        })
        .from(deficiency)
        .innerJoin(unit, eq(unit.id, deficiency.unitId))
        .where(and(eq(unit.siteId, id), eq(deficiency.status, 'open')))
        .orderBy(asc(deficiency.recordedAt));
      const contacts = await tx
        .select({ name: siteContact.name, email: siteContact.email })
        .from(siteContact)
        .where(eq(siteContact.siteId, id));
      return {
        siteName,
        customerName,
        contacts:
          billingEmail && !contacts.some((c) => c.email === billingEmail)
            ? [...contacts, { name: 'Billing', email: billingEmail }]
            : contacts,
        deficiencies: open.map((d) => ({ ...d, suggestedItemId: suggestPriceItem(d.type, items)?.id ?? null })),
      };
    });
  }

  @Staff('view_all_records')
  @Get('quotes')
  list(@Auth() auth: StaffAuth, @Filters(quoteQuery) query: z.infer<typeof quoteQuery>) {
    const keys = keyset(quote.createdAt, quote.id, 'desc', query);
    return this.db.tenant(auth.companyId, async (tx) => {
      const rows = await tx
        .select({
          id: quote.id,
          number: quote.number,
          status: quote.status,
          totalCents: quote.totalCents,
          sentAt: quote.sentAt,
          expiresOn: quote.expiresOn,
          decidedBy: quote.decidedBy,
          siteName: site.name,
          customerName: customer.name,
          sortKey: keys.sortKey,
        })
        .from(quote)
        .innerJoin(site, eq(site.id, quote.siteId))
        .innerJoin(customer, eq(customer.id, site.customerId))
        .where(
          and(
            query.status ? eq(quote.status, query.status) : undefined,
            query.siteId ? eq(quote.siteId, query.siteId) : undefined,
            keys.where,
          ),
        )
        .orderBy(...keys.orderBy)
        .limit(keys.limit);
      return keys.page(rows, (row) => row.id);
    });
  }

  @Staff('view_all_records')
  @Get('quotes/:id')
  one(@Auth() auth: StaffAuth, @Id() id: string) {
    return this.db.tenant(auth.companyId, async (tx) => {
      const [row] = await tx
        .select({ quote, siteName: site.name })
        .from(quote)
        .innerJoin(site, eq(site.id, quote.siteId))
        .where(eq(quote.id, id));
      const {
        quote: { companyId: _c, linkHash: _l, ...fields },
        siteName,
      } = found(row, 'Quote');
      const contacts = await tx
        .select({ name: siteContact.name, email: siteContact.email })
        .from(siteContact)
        .where(inArray(siteContact.siteId, [fields.siteId]));
      return { ...fields, siteName, contacts, lines: await this.quotes.lines(tx, id) };
    });
  }

  @Staff('draft_quotes')
  @Post('quotes')
  create(@Auth() auth: StaffAuth, @Input(quoteInput) body: z.infer<typeof quoteInput>) {
    return this.quotes.create(auth, body);
  }

  @Staff('draft_quotes')
  @Put('quotes/:id')
  @HttpCode(204)
  update(@Auth() auth: StaffAuth, @Id() id: string, @Input(quoteInput) body: z.infer<typeof quoteInput>) {
    return this.quotes.update(auth, id, body);
  }

  @Staff('view_all_records')
  @Get('quotes/:id/pdf')
  async pdf(@Auth() auth: StaffAuth, @Id() id: string, @Res() res: Response) {
    res
      .type('application/pdf')
      .setHeader('Content-Disposition', 'inline; filename="quote.pdf"')
      .send(await this.quotes.preview(auth.companyId, id));
  }

  @Staff('send_quotes')
  @Post('quotes/:id/send')
  @HttpCode(200)
  send(
    @Auth() auth: StaffAuth,
    @Id() id: string,
    @Input(sendInput) body: z.infer<typeof sendInput>,
    @Req() req: AppRequest,
  ) {
    const key = idempotencyKeyOf(req);
    return onceSlow(this.db, auth.companyId, `quote:${id}`, key, () => this.quotes.send(auth, id, body.to));
  }
}
