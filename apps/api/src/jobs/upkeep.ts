import { Inject, Injectable } from '@nestjs/common';
import { addDays, addMonths, APP_NAME, FREQUENCY_MONTHS, localDate, PLAN_LIMITS } from '@fip/core';
import { and, eq, inArray, isNull, lt, lte, sql } from 'drizzle-orm';
import { CONFIG, type Config } from '../config';
import { Db } from '../db/db';
import {
  appUser,
  authToken,
  company,
  idempotencyKey,
  quote,
  serviceAgreement,
  session,
  site,
  stripeEvent,
  visit,
} from '../db/schema';
import { flagServiceLife } from '../register/units';
import { QuoteService } from '../quotes/quote.service';
import { ReportService } from '../reports/report.service';
import { JobQueue, type Mail } from './queue';

/** Agreements create their visits this far ahead, so the office always sees the coming weeks. */
const AGREEMENT_HORIZON_DAYS = 35;

/**
 * Regular work for every company. It runs every 15 minutes and every step checks its own state first, so running it
 * twice, or late, changes nothing. Dates follow each company's own time zone.
 */
@Injectable()
export class Upkeep {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(JobQueue) private readonly jobs: JobQueue,
    @Inject(ReportService) private readonly reports: ReportService,
    @Inject(QuoteService) private readonly quotes: QuoteService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  async run(now = new Date()): Promise<void> {
    await this.reports.sweep();
    const companies = await this.db.system((tx) => tx.select().from(company));
    const failures: unknown[] = [];
    for (const row of companies) {
      try {
        await this.runCompany(row, now);
      } catch (error) {
        // One company's problem must not stop the others' reminders.
        failures.push(error);
      }
    }
    await this.db.system(async (tx) => {
      const old = sql`now() - interval '30 days'`;
      await tx.delete(authToken).where(lt(authToken.expiresAt, old));
      await tx.delete(session).where(lt(session.expiresAt, old));
      await tx.delete(idempotencyKey).where(lt(idempotencyKey.createdAt, old));
      await tx
        .delete(stripeEvent)
        .where(
          and(lt(stripeEvent.receivedAt, sql`now() - interval '90 days'`), sql`${stripeEvent.processedAt} is not null`),
        );
    });
    if (failures.length)
      throw new AggregateError(failures, `Upkeep failed for ${failures.length} of ${companies.length} companies`);
  }

  private async runCompany(row: typeof company.$inferSelect, now: Date): Promise<void> {
    const day = localDate(now, row.timezone);
    const mails = await this.db.tenant(row.id, async (tx) => {
      const out: Mail[] = [];
      await flagServiceLife(tx, row.id);

      if (PLAN_LIMITS[row.plan].calendarAndAgreements) {
        const due = await tx
          .select()
          .from(serviceAgreement)
          .where(
            and(
              eq(serviceAgreement.active, true),
              lte(serviceAgreement.nextVisitOn, addDays(day, AGREEMENT_HORIZON_DAYS)),
            ),
          )
          .for('update', { skipLocked: true });
        for (const agreement of due) {
          // Always counted from the first date, so a visit on the 31st returns to the 31st after a short month.
          let next = agreement.nextVisitOn;
          for (let i = 1; next <= addDays(day, AGREEMENT_HORIZON_DAYS); i++) {
            if (next >= day)
              await tx
                .insert(visit)
                .values({
                  companyId: row.id,
                  siteId: agreement.siteId,
                  technicianId: agreement.technicianId,
                  agreementId: agreement.id,
                  scheduledOn: next,
                  notes: agreement.notes,
                })
                .onConflictDoNothing();
            next = addMonths(agreement.nextVisitOn, FREQUENCY_MONTHS[agreement.frequency] * i);
          }
          await tx
            .update(serviceAgreement)
            .set({ nextVisitOn: next, updatedAt: now })
            .where(eq(serviceAgreement.id, agreement.id));
        }
      }

      if (row.visitReminders) {
        const tomorrow = addDays(day, 1);
        const visits = await tx
          .select({ id: visit.id, siteId: visit.siteId, siteName: site.name })
          .from(visit)
          .innerJoin(site, eq(site.id, visit.siteId))
          .where(and(eq(visit.scheduledOn, tomorrow), eq(visit.status, 'scheduled'), isNull(visit.reminderSentAt)))
          .for('update', { of: visit, skipLocked: true });
        for (const v of visits) {
          const { rows } = await tx.execute<{ email: string }>(
            sql`select email from site_contact where site_id = ${v.siteId}`,
          );
          await tx.update(visit).set({ reminderSentAt: now }).where(eq(visit.id, v.id));
          if (rows.length)
            out.push({
              to: rows.map((r) => r.email),
              subject: `${row.name} visits ${v.siteName} tomorrow`,
              lines: [
                `${row.name} plans to inspect the fire extinguishers at ${v.siteName} tomorrow.`,
                `Please make sure the technician can reach every unit.${row.phone ? ` To change the date, call ${row.phone}.` : ''}`,
              ],
              footer: `Sent by ${row.name} with ${APP_NAME}`,
            });
        }
      }

      const office = (
        await tx
          .select({ email: appUser.email })
          .from(appUser)
          .where(
            and(
              eq(appUser.active, true),
              inArray(appUser.role, ['owner', 'office']),
              sql`${appUser.passwordHash} is not null`,
            ),
          )
      ).map((u) => u.email);
      const expiring = await tx
        .select()
        .from(appUser)
        .where(
          and(
            eq(appUser.active, true),
            lte(appUser.licenseExpiresOn, addDays(day, 30)),
            sql`${appUser.licenseAlertedFor} is distinct from ${appUser.licenseExpiresOn}`,
          ),
        );
      for (const user of expiring) {
        await tx.update(appUser).set({ licenseAlertedFor: user.licenseExpiresOn }).where(eq(appUser.id, user.id));
        out.push({
          to: [...new Set([...office, user.email])],
          subject: `${user.name}'s license ${user.licenseExpiresOn! < day ? 'has expired' : 'expires soon'}`,
          lines: [
            `License ${user.licenseNumber || '(no number)'} of ${user.name} ${user.licenseExpiresOn! < day ? 'expired' : 'expires'} on ${user.licenseExpiresOn}. It is printed on inspection reports, so renew it and enter the new date.`,
          ],
          action: { label: 'Open the team page', url: `${this.config.WEB_URL}/app/team` },
        });
      }

      const expired = await tx
        .update(quote)
        .set({ status: 'expired', updatedAt: now })
        .where(and(eq(quote.status, 'sent'), lt(quote.expiresOn, day)))
        .returning({ id: quote.id });
      for (const q of expired) await this.quotes.reopen(tx, q.id);
      const reminders = await tx
        .update(quote)
        .set({ expiryReminderAt: now })
        .where(
          and(
            eq(quote.status, 'sent'),
            isNull(quote.expiryReminderAt),
            lte(quote.expiresOn, addDays(day, 3)),
            sql`${quote.validDays} > 3`,
          ),
        )
        .returning();
      for (const q of reminders)
        out.push({
          to: q.sentTo,
          subject: `Quote ${q.number} from ${row.name} expires on ${q.expiresOn}`,
          // The link is only stored as a hash, so the reminder points back to the first email.
          lines: [
            `Quote ${q.number} is still open and expires on ${q.expiresOn}. To answer it, use the link in our earlier email${row.phone ? ` or call ${row.phone}` : ''}.`,
          ],
          footer: `Sent by ${row.name} with ${APP_NAME}`,
        });
      return out;
    });
    for (const mail of mails) await this.jobs.mail(mail);
  }
}
