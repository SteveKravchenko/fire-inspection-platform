import { Controller, Get, HttpCode, Inject, Param, Post, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  APP_NAME,
  approveQuoteInput,
  declineQuoteInput,
  emailInput,
  PLAN_LIMITS,
  serviceRequestInput,
  tokenInput,
} from '@fip/core';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Response } from 'express';
import type { z } from 'zod';
import { audit } from '../common/audit';
import { Auth, COOKIES, cookiesOf, Portal, Public, RateLimit, type AppRequest, type PortalAuth } from '../common/auth';
import { randomToken, sha256 } from '../common/crypto';
import { found, Problem } from '../common/errors';
import { idempotencyKeyOf, once } from '../common/idempotency';
import { Id, Input } from '../common/zod';
import { CONFIG, type Config } from '../config';
import { Db, one, type Tx } from '../db/db';
import {
  appUser,
  authToken,
  company,
  portalUser,
  quote,
  report,
  serviceRequest,
  session,
  site,
  siteContact,
  unit,
  visit,
} from '../db/schema';
import { FileService } from '../files/file.service';
import { JobQueue } from '../jobs/queue';
import { QuoteService } from '../quotes/quote.service';
import { today, unitDueStatus } from '../register/units';
import { ReportService } from '../reports/report.service';

const SESSION_DAYS = 14;

/** The building contact's side. Every query starts from the sites linked to the signed-in contact. */
@ApiTags('Portal')
@Controller('portal')
export class PortalController {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(RateLimit) private readonly limits: RateLimit,
    @Inject(JobQueue) private readonly jobs: JobQueue,
    @Inject(QuoteService) private readonly quotes: QuoteService,
    @Inject(ReportService) private readonly reports: ReportService,
    @Inject(FileService) private readonly files: FileService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  /** Always answers the same, so the page does not reveal who is a customer. */
  @Public()
  @Post('auth/request')
  @HttpCode(202)
  async requestLink(@Input(emailInput) body: z.infer<typeof emailInput>, @Req() req: AppRequest) {
    await this.limits.hit(`magic:${req.ip}`, 20, 3600);
    await this.limits.hit(`magic:${body.email}`, 5, 900);
    const links = await this.db.system(async (tx) => {
      const users = await tx
        .select({ id: portalUser.id, companyId: portalUser.companyId, companyName: company.name })
        .from(portalUser)
        .innerJoin(company, eq(company.id, portalUser.companyId))
        .where(
          and(
            eq(portalUser.email, body.email),
            sql`exists (select 1 from site_contact c where c.portal_user_id = ${portalUser.id})`,
          ),
        );
      const out: { companyName: string; token: string }[] = [];
      for (const user of users) {
        const token = randomToken();
        await tx.insert(authToken).values({
          companyId: user.companyId,
          kind: 'magic_link',
          tokenHash: sha256(token),
          portalUserId: user.id,
          expiresAt: new Date(Date.now() + 30 * 60_000),
        });
        out.push({ companyName: user.companyName, token });
      }
      return out;
    });
    for (const link of links)
      await this.jobs.mail({
        to: [body.email],
        subject: `Your sign-in link for ${link.companyName}`,
        lines: [
          `Use this link to see your sites and inspection reports from ${link.companyName}. It works once, for 30 minutes.`,
        ],
        action: { label: 'Sign in', url: `${this.config.WEB_URL}/portal/enter#${link.token}` },
        footer: `Sent by ${link.companyName} with ${APP_NAME}. If you did not ask for this, ignore it.`,
      });
    return { status: 'sent' };
  }

  @Public()
  @Post('auth/verify')
  @HttpCode(204)
  async verify(
    @Input(tokenInput) body: z.infer<typeof tokenInput>,
    @Req() req: AppRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const secret = randomToken();
    const id = await this.db.system(async (tx) => {
      const [used] = await tx
        .update(authToken)
        .set({ usedAt: new Date() })
        .where(
          and(
            eq(authToken.tokenHash, sha256(body.token)),
            eq(authToken.kind, 'magic_link'),
            isNull(authToken.usedAt),
            sql`${authToken.expiresAt} > now()`,
          ),
        )
        .returning();
      if (!used?.portalUserId)
        throw new Problem(410, 'link_expired', 'This link has expired or was already used. Ask for a new one.');
      const created = one(
        await tx
          .insert(session)
          .values({
            companyId: used.companyId,
            portalUserId: used.portalUserId,
            secretHash: sha256(secret),
            userAgent: (req.headers['user-agent'] ?? '').slice(0, 200),
            expiresAt: new Date(Date.now() + SESSION_DAYS * 86_400_000),
          })
          .returning({ id: session.id }),
      );
      return created.id;
    });
    const base = {
      secure: this.config.WEB_URL.startsWith('https'),
      sameSite: 'lax' as const,
      path: '/',
      maxAge: SESSION_DAYS * 86_400_000,
    };
    res.cookie(COOKIES.portal, `${id}.${secret}`, { ...base, httpOnly: true });
    res.cookie(COOKIES.csrf, cookiesOf(req)[COOKIES.csrf] ?? randomToken(), base);
  }

  @Portal()
  @Post('auth/logout')
  @HttpCode(204)
  async logout(@Auth() auth: PortalAuth, @Res({ passthrough: true }) res: Response) {
    await this.db.tenant(auth.companyId, (tx) =>
      tx.update(session).set({ revokedAt: new Date() }).where(eq(session.id, auth.sessionId)),
    );
    res.clearCookie(COOKIES.portal, { path: '/' });
  }

  private async mySites(tx: Tx, auth: PortalAuth): Promise<string[]> {
    const rows = await tx
      .select({ id: siteContact.siteId })
      .from(siteContact)
      .where(eq(siteContact.portalUserId, auth.id));
    return rows.map((row) => row.id);
  }
  private async mySite(tx: Tx, auth: PortalAuth, siteId: string) {
    if (!(await this.mySites(tx, auth)).includes(siteId)) found(null, 'Site');
  }

  @Portal()
  @Get('sites')
  sites(@Auth() auth: PortalAuth) {
    return this.db.tenant(auth.companyId, async (tx) => {
      const ids = await this.mySites(tx, auth);
      const day = await today(tx, auth.companyId);
      const { name, phone, email } = one(await tx.select().from(company).where(eq(company.id, auth.companyId)));
      const items = ids.length
        ? await tx
            .select({
              id: site.id,
              name: site.name,
              address: site.address,
              counts: sql<Record<string, number>>`(
                select coalesce(jsonb_object_agg(x.state, x.n), '{}') from (
                  select case when unit.status = 'in_service' then ${unitDueStatus(day)} else unit.status end as state, count(*)::int as n
                  from unit where unit.site_id = site.id and unit.status <> 'removed' group by 1) x)`,
              openDeficiencies: sql<number>`(select count(*)::int from deficiency d join unit u on u.id = d.unit_id where u.site_id = site.id and d.status <> 'fixed')`,
              nextVisitOn: sql<
                string | null
              >`(select min(v.scheduled_on)::text from visit v where v.site_id = site.id and v.status = 'scheduled' and v.scheduled_on >= ${day}::date)`,
            })
            .from(site)
            .where(inArray(site.id, ids))
            .orderBy(asc(site.name))
        : [];
      return {
        me: { name: auth.name, email: auth.email },
        company: { name, phone, email },
        multiSite: PLAN_LIMITS[auth.plan].portalMultiSite,
        items,
      };
    });
  }

  @Portal()
  @Get('sites/:id')
  siteDetail(@Auth() auth: PortalAuth, @Id() id: string) {
    return this.db.tenant(auth.companyId, async (tx) => {
      await this.mySite(tx, auth, id);
      const day = await today(tx, auth.companyId);
      const head = one(
        await tx.select({ id: site.id, name: site.name, address: site.address }).from(site).where(eq(site.id, id)),
      );
      const units = await tx
        .select({
          id: unit.id,
          tagCode: unit.tagCode,
          type: unit.type,
          size: unit.size,
          building: unit.building,
          floor: unit.floor,
          room: unit.room,
          spot: unit.spot,
          status: unit.status,
          due: sql<string>`${unitDueStatus(day)}`,
          nextDueOn: sql<string | null>`(select min(d.due_on)::text from service_due d where d.unit_id = unit.id)`,
        })
        .from(unit)
        .where(and(eq(unit.siteId, id), inArray(unit.status, ['in_service', 'missing'])))
        .orderBy(asc(unit.building), asc(unit.floor), asc(unit.room), asc(unit.id))
        .limit(5000);
      return { ...head, units };
    });
  }

  @Portal()
  @Get('reports')
  reportList(@Auth() auth: PortalAuth) {
    return this.db.tenant(auth.companyId, async (tx) => {
      const ids = await this.mySites(tx, auth);
      if (ids.length === 0) return { items: [] };
      // The newest version of each visit's report, so a corrected report replaces the one before it.
      const items = await tx
        .selectDistinctOn([visit.scheduledOn, report.visitId], {
          id: report.id,
          version: report.version,
          siteName: site.name,
          siteId: site.id,
          visitOn: visit.scheduledOn,
          createdAt: report.createdAt,
        })
        .from(report)
        .innerJoin(visit, eq(visit.id, report.visitId))
        .innerJoin(site, eq(site.id, visit.siteId))
        .where(inArray(visit.siteId, ids))
        .orderBy(desc(visit.scheduledOn), report.visitId, desc(report.version))
        .limit(500);
      return { items };
    });
  }

  @Portal()
  @Get('reports/:id/pdf')
  async reportPdf(@Auth() auth: PortalAuth, @Id() id: string, @Res() res: Response) {
    const storageKey = await this.db.tenant(auth.companyId, async (tx) => {
      const row = await this.reports.pdfOf(tx, id);
      await this.mySite(tx, auth, row.siteId);
      return row.storageKey;
    });
    res
      .type('application/pdf')
      .setHeader('Content-Disposition', 'attachment; filename="inspection-report.pdf"')
      .send(await this.files.read(storageKey));
  }

  @Portal()
  @Get('quotes')
  quoteList(@Auth() auth: PortalAuth) {
    return this.db.tenant(auth.companyId, async (tx) => {
      const ids = await this.mySites(tx, auth);
      if (ids.length === 0) return { items: [] };
      const items = await tx
        .select({
          id: quote.id,
          number: quote.number,
          status: quote.status,
          totalCents: quote.totalCents,
          expiresOn: quote.expiresOn,
          siteName: site.name,
        })
        .from(quote)
        .innerJoin(site, eq(site.id, quote.siteId))
        .where(and(inArray(quote.siteId, ids), sql`${quote.status} <> 'draft'`))
        .orderBy(desc(quote.createdAt))
        .limit(200);
      return { items };
    });
  }

  private async myQuote(auth: PortalAuth, id: string) {
    await this.db.tenant(auth.companyId, async (tx) => {
      const row = found(
        (await tx.select({ siteId: quote.siteId, status: quote.status }).from(quote).where(eq(quote.id, id)))[0],
        'Quote',
      );
      await this.mySite(tx, auth, row.siteId);
    });
  }

  @Portal()
  @Get('quotes/:id')
  async quoteDetail(@Auth() auth: PortalAuth, @Id() id: string) {
    await this.myQuote(auth, id);
    return this.quotes.forContact(auth.companyId, id);
  }

  @Portal()
  @Post('quotes/:id/approve')
  @HttpCode(200)
  async approve(
    @Auth() auth: PortalAuth,
    @Id() id: string,
    @Input(approveQuoteInput) body: z.infer<typeof approveQuoteInput>,
    @Req() req: AppRequest,
  ) {
    await this.myQuote(auth, id);
    return this.decide(auth.companyId, id, 'approve', body, req);
  }

  @Portal()
  @Post('quotes/:id/decline')
  @HttpCode(200)
  async decline(
    @Auth() auth: PortalAuth,
    @Id() id: string,
    @Input(declineQuoteInput) body: z.infer<typeof declineQuoteInput>,
    @Req() req: AppRequest,
  ) {
    await this.myQuote(auth, id);
    return this.decide(auth.companyId, id, 'decline', body, req);
  }

  private async decide(companyId: string, id: string, action: 'approve' | 'decline', body: unknown, req: AppRequest) {
    const key = idempotencyKeyOf(req);
    let notify: (() => Promise<void>) | undefined;
    const result = await this.db.tenant(companyId, (tx) =>
      once(tx, companyId, `decision:${id}`, key, async () => {
        const { notify: tell, ...answer } =
          action === 'approve'
            ? await this.quotes.approve(tx, companyId, id, body as z.infer<typeof approveQuoteInput>, req.ip ?? '')
            : await this.quotes.decline(tx, companyId, id, body as z.infer<typeof declineQuoteInput>, req.ip ?? '');
        notify = tell;
        return answer;
      }),
    );
    await notify?.();
    return result;
  }

  @Portal()
  @Post('requests')
  async requestService(
    @Auth() auth: PortalAuth,
    @Input(serviceRequestInput) body: z.infer<typeof serviceRequestInput>,
  ) {
    await this.limits.hit(`request:${auth.id}`, 10, 3600);
    const { id, siteName, office } = await this.db.tenant(auth.companyId, async (tx) => {
      await this.mySite(tx, auth, body.siteId);
      const row = one(
        await tx
          .insert(serviceRequest)
          .values({ ...body, companyId: auth.companyId, portalUserId: auth.id })
          .returning({ id: serviceRequest.id }),
      );
      await audit(tx, { ...auth, id: null, name: `${auth.name} (customer)` }, 'service.requested', {
        type: 'service_request',
        id: row.id,
        after: body,
      });
      const { name } = one(await tx.select({ name: site.name }).from(site).where(eq(site.id, body.siteId)));
      const users = await tx
        .select({ email: appUser.email })
        .from(appUser)
        .where(
          and(
            eq(appUser.active, true),
            inArray(appUser.role, ['owner', 'office']),
            sql`${appUser.passwordHash} is not null`,
          ),
        );
      return { id: row.id, siteName: name, office: users.map((u) => u.email) };
    });
    await this.jobs.mail({
      to: office,
      subject: `Service request: ${siteName}`,
      lines: [`${auth.name} (${auth.email}) wrote:`, body.message],
      action: { label: 'Open requests', url: `${this.config.WEB_URL}/app/review` },
    });
    return { id };
  }

  /* The emailed quote link. The token is the permission, so no account is needed. */

  private async linked(req: AppRequest, token: string) {
    await this.limits.hit(`quote-link:${req.ip}`, 60);
    return this.quotes.byLink(token);
  }

  @Public()
  @Get('quote-links/:token')
  async linkedQuote(@Param('token') token: string, @Req() req: AppRequest) {
    const { companyId, id } = await this.linked(req, token);
    return this.quotes.forContact(companyId, id);
  }

  @Public()
  @Post('quote-links/:token/approve')
  @HttpCode(200)
  async linkedApprove(
    @Param('token') token: string,
    @Input(approveQuoteInput) body: z.infer<typeof approveQuoteInput>,
    @Req() req: AppRequest,
  ) {
    const { companyId, id } = await this.linked(req, token);
    return this.decide(companyId, id, 'approve', body, req);
  }

  @Public()
  @Post('quote-links/:token/decline')
  @HttpCode(200)
  async linkedDecline(
    @Param('token') token: string,
    @Input(declineQuoteInput) body: z.infer<typeof declineQuoteInput>,
    @Req() req: AppRequest,
  ) {
    const { companyId, id } = await this.linked(req, token);
    return this.decide(companyId, id, 'decline', body, req);
  }
}
