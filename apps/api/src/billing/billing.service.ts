import { Inject, Injectable } from '@nestjs/common';
import { PLANS, type Plan, type SubscriptionStatus } from '@fip/core';
import { and, eq, isNull, sql } from 'drizzle-orm';
import Stripe from 'stripe';
import { z } from 'zod';
import { audit, systemActor, type Actor } from '../common/audit';
import { Problem } from '../common/errors';
import { CONFIG, type Config } from '../config';
import { Db, one } from '../db/db';
import { company, stripeEvent } from '../db/schema';
import { JobQueue } from '../jobs/queue';

const pricesSchema = z.partialRecord(z.enum(PLANS), z.object({ month: z.string(), year: z.string() }));

/** What a Stripe subscription status means here. Anything unknown counts as past due, which still has a grace period. */
export function mapStatus(status: string): SubscriptionStatus {
  if (status === 'active' || status === 'trialing') return 'active';
  if (status === 'canceled' || status === 'incomplete_expired') return 'canceled';
  return 'past_due';
}

@Injectable()
export class BillingService {
  private readonly stripe: Stripe | null;
  private readonly prices: z.infer<typeof pricesSchema>;

  constructor(
    @Inject(CONFIG) private readonly config: Config,
    @Inject(Db) private readonly db: Db,
    @Inject(JobQueue) private readonly jobs: JobQueue,
  ) {
    this.stripe = config.STRIPE_SECRET_KEY ? new Stripe(config.STRIPE_SECRET_KEY) : null;
    this.prices = pricesSchema.parse(JSON.parse(config.STRIPE_PRICES));
  }

  private client(): Stripe {
    if (!this.stripe)
      throw new Problem(503, 'billing_not_configured', 'Online billing is not set up on this server yet.');
    return this.stripe;
  }

  async checkout(actor: Actor, plan: Plan, interval: 'month' | 'year'): Promise<{ url: string }> {
    const stripe = this.client();
    const price = this.prices[plan]?.[interval];
    if (!price) throw new Problem(503, 'billing_not_configured', 'This plan has no price set up yet.');
    const row = one(
      await this.db.tenant(actor.companyId, (tx) => tx.select().from(company).where(eq(company.id, actor.companyId))),
    );
    if (row.stripeSubscriptionId && row.subscriptionStatus !== 'canceled')
      throw new Problem(409, 'already_subscribed', 'You already have a subscription. Change it under Manage billing.');
    let customerId = row.stripeCustomerId;
    if (!customerId) {
      const created = await stripe.customers.create(
        { name: row.name, email: row.email || undefined, metadata: { companyId: row.id } },
        { idempotencyKey: `customer-${row.id}` },
      );
      customerId = created.id;
      await this.db.tenant(row.id, (tx) =>
        tx
          .update(company)
          .set({ stripeCustomerId: customerId })
          .where(and(eq(company.id, row.id), isNull(company.stripeCustomerId))),
      );
    }
    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      customer: customerId,
      line_items: [{ price, quantity: 1 }],
      subscription_data: { metadata: { companyId: row.id } },
      success_url: `${this.config.WEB_URL}/app/settings/billing?done=1`,
      cancel_url: `${this.config.WEB_URL}/app/settings/billing`,
    });
    return { url: session.url! };
  }

  async portal(actor: Actor): Promise<{ url: string }> {
    const stripe = this.client();
    const row = one(
      await this.db.tenant(actor.companyId, (tx) => tx.select().from(company).where(eq(company.id, actor.companyId))),
    );
    if (!row.stripeCustomerId) throw new Problem(409, 'no_subscription', 'Choose a plan first.');
    const session = await stripe.billingPortal.sessions.create({
      customer: row.stripeCustomerId,
      return_url: `${this.config.WEB_URL}/app/settings/billing`,
    });
    return { url: session.url };
  }

  /** Checks the signature, stores the event once and answers at once. The work happens in a job. */
  async receive(rawBody: Buffer | undefined, signature: string | undefined): Promise<void> {
    if (!this.config.STRIPE_WEBHOOK_SECRET)
      throw new Problem(503, 'billing_not_configured', 'Webhooks are not set up.');
    let event: Stripe.Event;
    try {
      event = Stripe.webhooks.constructEvent(
        rawBody ?? Buffer.alloc(0),
        signature ?? '',
        this.config.STRIPE_WEBHOOK_SECRET,
      );
    } catch {
      throw new Problem(400, 'bad_signature', 'The webhook signature is not valid');
    }
    await this.db.system((tx) =>
      tx.insert(stripeEvent).values({ id: event.id, type: event.type, payload: event }).onConflictDoNothing(),
    );
    await this.jobs.add('stripe-event', { eventId: event.id });
  }

  /** Runs each event once: the row is locked, and marked processed in the same transaction as its effect. */
  async process(eventId: string): Promise<boolean> {
    return this.db.system(async (tx) => {
      const [row] = await tx
        .select()
        .from(stripeEvent)
        .where(and(eq(stripeEvent.id, eventId), isNull(stripeEvent.processedAt)))
        .for('update');
      if (!row) return false;
      const event = row.payload as Stripe.Event;
      if (event.type.startsWith('customer.subscription.')) {
        const sub = event.data.object as Stripe.Subscription;
        const customerId = typeof sub.customer === 'string' ? sub.customer : sub.customer.id;
        const [target] = await tx.select().from(company).where(eq(company.stripeCustomerId, customerId)).for('update');
        // Stripe does not promise the order of events, so an older one must not undo a newer one.
        const { newest } = one(
          (
            await tx.execute<{ newest: number | null }>(sql`
              select max((payload->>'created')::bigint)::int as newest from stripe_event
              where processed_at is not null and type like 'customer.subscription.%' and payload->'data'->'object'->>'id' = ${sub.id}`)
          ).rows,
        );
        const otherSubscription =
          target?.stripeSubscriptionId &&
          target.stripeSubscriptionId !== sub.id &&
          event.type === 'customer.subscription.deleted';
        if (target && !otherSubscription && (newest === null || event.created >= newest)) {
          const status = event.type === 'customer.subscription.deleted' ? 'canceled' : mapStatus(sub.status);
          const item = sub.items.data[0];
          const plan = (Object.keys(this.prices) as Plan[]).find((p) =>
            Object.values(this.prices[p]!).includes(item?.price.id ?? ''),
          );
          const change = {
            subscriptionStatus: status,
            plan: plan ?? target.plan,
            stripeSubscriptionId: sub.id,
            pastDueSince: status === 'past_due' ? (target.pastDueSince ?? new Date(event.created * 1000)) : null,
            currentPeriodEnd: item?.current_period_end
              ? new Date(item.current_period_end * 1000)
              : target.currentPeriodEnd,
          };
          await tx.update(company).set(change).where(eq(company.id, target.id));
          await audit(tx, systemActor(target.id), 'subscription.changed', {
            type: 'company',
            id: target.id,
            before: { plan: target.plan, status: target.subscriptionStatus },
            after: { plan: change.plan, status },
          });
        }
      }
      await tx.update(stripeEvent).set({ processedAt: new Date() }).where(eq(stripeEvent.id, eventId));
      return true;
    });
  }
}
