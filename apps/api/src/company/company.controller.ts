import { Controller, Get, HttpCode, Inject, Patch, Post, Put } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  APP_NAME,
  can,
  canManageRole,
  companyInput,
  inviteInput,
  PLAN_LIMITS,
  priceItemInput,
  ruleSetInput,
  seatAvailable,
  userUpdateInput,
  uuid,
  type Role,
} from '@fip/core';
import { and, asc, count, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service';
import { audit, diff } from '../common/audit';
import { Auth, requirePlan, Staff, type StaffAuth } from '../common/auth';
import { conflict, forbidden, found, notFound, Problem } from '../common/errors';
import { keyset, pageQuery } from '../common/page';
import { Filters, Id, Input } from '../common/zod';
import { CONFIG, type Config } from '../config';
import { Db, isUniqueViolation, one, type Tx } from '../db/db';
import {
  appUser,
  auditLog,
  authToken,
  company,
  customer,
  file,
  priceItem,
  ruleSet,
  ruleSetVersion,
  session,
  site,
  unit,
} from '../db/schema';
import { FileService } from '../files/file.service';
import { JobQueue } from '../jobs/queue';
import { recalculate } from '../register/units';

const companyUpdate = companyInput.partial();
const logoInput = z.object({ fileId: uuid.nullable() });

/** Units whose due dates depend on a rule set, directly or through the customer or the company default. */
async function recalculateFor(tx: Tx, companyId: string, ruleSetId: string | null) {
  const rows = await tx
    .select({ id: unit.id })
    .from(unit)
    .innerJoin(site, eq(site.id, unit.siteId))
    .innerJoin(customer, eq(customer.id, site.customerId))
    .innerJoin(company, eq(company.id, unit.companyId))
    .where(
      ruleSetId
        ? sql`coalesce(${site.ruleSetId}, ${customer.ruleSetId}, ${company.defaultRuleSetId}) = ${ruleSetId}`
        : undefined,
    );
  await recalculate(
    tx,
    companyId,
    rows.map((row) => row.id),
  );
}

@ApiTags('Company and team')
@Controller()
export class CompanyController {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(JobQueue) private readonly jobs: JobQueue,
    @Inject(FileService) private readonly files: FileService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  @Staff()
  @Get('company')
  async getCompany(@Auth() auth: StaffAuth) {
    return this.db.tenant(auth.companyId, async (tx) => {
      const row = one(await tx.select().from(company).where(eq(company.id, auth.companyId)));
      const { stripeCustomerId: _c, stripeSubscriptionId, syncXid: _x, ...rest } = row;
      return {
        ...rest,
        hasSubscription: stripeSubscriptionId !== null,
        logoUrl: row.logoFileId ? await this.files.linkTo(tx, row.logoFileId) : null,
      };
    });
  }

  @Staff('manage_company')
  @Patch('company')
  async updateCompany(@Auth() auth: StaffAuth, @Input(companyUpdate) body: z.infer<typeof companyUpdate>) {
    await this.db.tenant(auth.companyId, async (tx) => {
      const row = one(await tx.select().from(company).where(eq(company.id, auth.companyId)));
      const change = diff(row, body);
      if (!change) return;
      if (change.after.brandColor) requirePlan(auth.plan, 'customBranding');
      if (body.defaultRuleSetId)
        found((await tx.select().from(ruleSet).where(eq(ruleSet.id, body.defaultRuleSetId)))[0], 'Rule set');
      await tx
        .update(company)
        .set({ ...body, updatedAt: new Date() })
        .where(eq(company.id, auth.companyId));
      await audit(tx, auth, 'company.updated', { type: 'company', id: auth.companyId, ...change });
      if ('defaultRuleSetId' in change.after || 'timezone' in change.after)
        await recalculateFor(tx, auth.companyId, null);
    });
    return this.getCompany(auth);
  }

  @Staff('manage_company')
  @Put('company/logo')
  @HttpCode(204)
  async setLogo(@Auth() auth: StaffAuth, @Input(logoInput) body: z.infer<typeof logoInput>) {
    if (body.fileId) requirePlan(auth.plan, 'customBranding');
    await this.db.tenant(auth.companyId, async (tx) => {
      if (body.fileId)
        found(
          (
            await tx
              .select()
              .from(file)
              .where(and(eq(file.id, body.fileId), eq(file.kind, 'logo'), eq(file.status, 'uploaded')))
          )[0],
          'Logo',
        );
      await tx.update(company).set({ logoFileId: body.fileId }).where(eq(company.id, auth.companyId));
      await audit(tx, auth, 'company.logo_changed', { type: 'company', id: auth.companyId });
    });
  }

  @Staff()
  @Get('users')
  async users(@Auth() auth: StaffAuth) {
    const rows = await this.db.tenant(auth.companyId, (tx) =>
      tx
        .select({
          id: appUser.id,
          name: appUser.name,
          email: appUser.email,
          role: appUser.role,
          active: appUser.active,
          licenseNumber: appUser.licenseNumber,
          licenseExpiresOn: appUser.licenseExpiresOn,
          pending: sql<boolean>`${appUser.passwordHash} is null`,
          lastSeenAt: sql<string | null>`(select max(s.created_at) from session s where s.user_id = app_user.id)`,
        })
        .from(appUser)
        .where(isNull(appUser.deletedAt))
        .orderBy(asc(appUser.name)),
    );
    return can(auth.role, 'manage_team') ? rows : rows.filter((row) => row.id === auth.id);
  }

  @Staff('manage_team')
  @Post('users')
  async invite(@Auth() auth: StaffAuth, @Input(inviteInput) body: z.infer<typeof inviteInput>) {
    if (!canManageRole(auth.role, body.role)) throw forbidden('Only an owner can add an owner');
    try {
      const { id, token, companyName } = await this.db.tenant(auth.companyId, async (tx) => {
        await this.checkSeat(tx, auth, body.role);
        const user = one(
          await tx
            .insert(appUser)
            .values({ ...body, companyId: auth.companyId })
            .returning(),
        );
        await audit(tx, auth, 'user.invited', {
          type: 'user',
          id: user.id,
          after: { email: body.email, role: body.role },
        });
        const { name } = one(
          await tx.select({ name: company.name }).from(company).where(eq(company.id, auth.companyId)),
        );
        return { id: user.id, token: await this.auth.createToken(tx, user, 'invite', 7 * 24), companyName: name };
      });
      await this.sendInvite(body.email, body.name, companyName, auth.name, token);
      return { id };
    } catch (error) {
      if (isUniqueViolation(error, 'app_user_email_unique'))
        throw conflict('email_in_use', 'That email already has an account.');
      throw error;
    }
  }

  private sendInvite(to: string, name: string, companyName: string, by: string, token: string) {
    return this.jobs.mail({
      to: [to],
      subject: `${by} invited you to ${companyName} on ${APP_NAME}`,
      lines: [
        `Hi ${name},`,
        `${by} added you to ${companyName}. Choose a password to get started. The link works for 7 days.`,
      ],
      action: { label: 'Accept invitation', url: `${this.config.WEB_URL}/accept-invite#${token}` },
    });
  }

  /** Locks the company row, so two invitations at once cannot both take the last seat. */
  private async checkSeat(tx: Tx, auth: StaffAuth, role: Role, exceptUserId?: string) {
    const { plan } = one(
      await tx.select({ plan: company.plan }).from(company).where(eq(company.id, auth.companyId)).for('update'),
    );
    const active = await tx
      .select({ id: appUser.id, role: appUser.role })
      .from(appUser)
      .where(eq(appUser.active, true));
    if (
      !seatAvailable(
        plan,
        role,
        active.filter((u) => u.id !== exceptUserId).map((u) => u.role),
      )
    ) {
      const limits = PLAN_LIMITS[plan];
      const what =
        role === 'technician'
          ? `${limits.technicians} technician(s)`
          : `${limits.officeUsers} office user(s), owners included`;
      throw new Problem(
        402,
        'plan_limit',
        `The ${limits.name} plan includes ${what}. Upgrade or deactivate someone first.`,
      );
    }
  }

  @Staff('manage_team')
  @Post('users/:id/resend-invite')
  @HttpCode(204)
  async resend(@Auth() auth: StaffAuth, @Id() id: string) {
    const invite = await this.db.tenant(auth.companyId, async (tx) => {
      const user = found(
        (
          await tx
            .select()
            .from(appUser)
            .where(and(eq(appUser.id, id), eq(appUser.active, true)))
        )[0],
        'User',
      );
      if (user.passwordHash) throw conflict('already_joined', 'This person has already joined.');
      await tx
        .update(authToken)
        .set({ usedAt: new Date() })
        .where(and(eq(authToken.userId, id), isNull(authToken.usedAt)));
      const { name } = one(await tx.select({ name: company.name }).from(company).where(eq(company.id, auth.companyId)));
      return { user, companyName: name, token: await this.auth.createToken(tx, user, 'invite', 7 * 24) };
    });
    await this.sendInvite(invite.user.email, invite.user.name, invite.companyName, auth.name, invite.token);
  }

  @Staff('manage_team')
  @Patch('users/:id')
  @HttpCode(204)
  async updateUser(
    @Auth() auth: StaffAuth,
    @Id() id: string,
    @Input(userUpdateInput) body: z.infer<typeof userUpdateInput>,
  ) {
    await this.db.tenant(auth.companyId, async (tx) => {
      // The company row is the lock for every change to who owns it and how many seats are used.
      await tx.select({ id: company.id }).from(company).where(eq(company.id, auth.companyId)).for('update');
      const user = found(
        (
          await tx
            .select()
            .from(appUser)
            .where(and(eq(appUser.id, id), isNull(appUser.deletedAt)))
        )[0],
        'User',
      );
      if (!canManageRole(auth.role, user.role) || (body.role && !canManageRole(auth.role, body.role)))
        throw forbidden('Only an owner can change an owner');
      const change = diff(user, body);
      if (!change) return;
      const roleAfter = body.role ?? user.role;
      const activeAfter = body.active ?? user.active;
      if (user.role === 'owner' && user.active && (roleAfter !== 'owner' || !activeAfter)) {
        const { owners } = one(
          await tx
            .select({ owners: count() })
            .from(appUser)
            .where(and(eq(appUser.role, 'owner'), eq(appUser.active, true))),
        );
        if (owners === 1) throw conflict('last_owner', 'A company needs at least one owner.');
      }
      if (activeAfter && (!user.active || roleAfter !== user.role)) await this.checkSeat(tx, auth, roleAfter, id);
      await tx
        .update(appUser)
        .set({ ...body, updatedAt: new Date() })
        .where(eq(appUser.id, id));
      if (!activeAfter || roleAfter !== user.role)
        await tx
          .update(session)
          .set({ revokedAt: new Date() })
          .where(and(eq(session.userId, id), isNull(session.revokedAt)));
      await audit(tx, auth, 'user.updated', { type: 'user', id, ...change });
    });
  }

  /** Signs a person out everywhere, for example when a phone is lost. */
  @Staff('manage_team')
  @Post('users/:id/sign-out')
  @HttpCode(204)
  async signOutUser(@Auth() auth: StaffAuth, @Id() id: string) {
    await this.db.tenant(auth.companyId, async (tx) => {
      const user = found((await tx.select().from(appUser).where(eq(appUser.id, id)))[0], 'User');
      if (!canManageRole(auth.role, user.role)) throw forbidden();
      await tx
        .update(session)
        .set({ revokedAt: new Date() })
        .where(and(eq(session.userId, id), isNull(session.revokedAt)));
      await audit(tx, auth, 'user.signed_out_everywhere', { type: 'user', id });
    });
  }

  @Staff()
  @Get('price-items')
  priceItems(@Auth() auth: StaffAuth) {
    return this.db.tenant(auth.companyId, (tx) =>
      tx
        .select({
          id: priceItem.id,
          name: priceItem.name,
          kind: priceItem.kind,
          unitPriceCents: priceItem.unitPriceCents,
          active: priceItem.active,
        })
        .from(priceItem)
        .orderBy(desc(priceItem.active), asc(priceItem.name)),
    );
  }

  @Staff('manage_company')
  @Post('price-items')
  addPriceItem(@Auth() auth: StaffAuth, @Input(priceItemInput) body: z.infer<typeof priceItemInput>) {
    return this.db.tenant(auth.companyId, async (tx) => {
      const row = one(
        await tx
          .insert(priceItem)
          .values({ ...body, companyId: auth.companyId })
          .returning({ id: priceItem.id }),
      );
      await audit(tx, auth, 'price_item.created', { type: 'price_item', id: row.id, after: body });
      return row;
    });
  }

  @Staff('manage_company')
  @Put('price-items/:id')
  @HttpCode(204)
  async updatePriceItem(
    @Auth() auth: StaffAuth,
    @Id() id: string,
    @Input(priceItemInput) body: z.infer<typeof priceItemInput>,
  ) {
    await this.db.tenant(auth.companyId, async (tx) => {
      const row = found((await tx.select().from(priceItem).where(eq(priceItem.id, id)))[0], 'Price item');
      const change = diff(row, body);
      if (!change) return;
      await tx
        .update(priceItem)
        .set({ ...body, updatedAt: new Date() })
        .where(eq(priceItem.id, id));
      await audit(tx, auth, 'price_item.updated', { type: 'price_item', id, ...change });
    });
  }

  @Staff()
  @Get('rule-sets')
  ruleSets(@Auth() auth: StaffAuth) {
    return this.db.tenant(auth.companyId, async (tx) => {
      const rows = await tx.select().from(ruleSet).orderBy(asc(ruleSet.createdAt));
      return rows.map(({ syncXid: _x, companyId: _c, ...row }) => row);
    });
  }

  @Staff('manage_rules')
  @Post('rule-sets')
  createRuleSet(@Auth() auth: StaffAuth, @Input(ruleSetInput) body: z.infer<typeof ruleSetInput>) {
    return this.db.tenant(auth.companyId, async (tx) => {
      const row = one(
        await tx
          .insert(ruleSet)
          .values({ ...body, companyId: auth.companyId })
          .returning({ id: ruleSet.id }),
      );
      await tx
        .insert(ruleSetVersion)
        .values({ ...body, companyId: auth.companyId, ruleSetId: row.id, version: 1, changedBy: auth.name });
      await audit(tx, auth, 'rule_set.created', { type: 'rule_set', id: row.id, after: body });
      return row;
    });
  }

  @Staff('manage_rules')
  @Put('rule-sets/:id')
  updateRuleSet(@Auth() auth: StaffAuth, @Id() id: string, @Input(ruleSetInput) body: z.infer<typeof ruleSetInput>) {
    return this.db.tenant(auth.companyId, async (tx) => {
      const row = found((await tx.select().from(ruleSet).where(eq(ruleSet.id, id)).for('update'))[0], 'Rule set');
      const change = diff(row, body);
      if (!change) return { version: row.version };
      const version = row.version + 1;
      await tx
        .update(ruleSet)
        .set({ ...body, version, updatedAt: new Date() })
        .where(eq(ruleSet.id, id));
      await tx
        .insert(ruleSetVersion)
        .values({ ...body, companyId: auth.companyId, ruleSetId: id, version, changedBy: auth.name });
      await audit(tx, auth, 'rule_set.updated', { type: 'rule_set', id, ...change });
      await recalculateFor(tx, auth.companyId, id);
      return { version };
    });
  }

  @Staff()
  @Get('rule-sets/:id/versions')
  ruleSetVersions(@Auth() auth: StaffAuth, @Id() id: string) {
    return this.db.tenant(auth.companyId, async (tx) => {
      const rows = await tx
        .select()
        .from(ruleSetVersion)
        .where(eq(ruleSetVersion.ruleSetId, id))
        .orderBy(desc(ruleSetVersion.version))
        .limit(100);
      if (rows.length === 0) throw notFound('Rule set');
      return rows.map(({ companyId: _c, ...row }) => row);
    });
  }

  @Staff('view_audit')
  @Get('audit-log')
  auditLog(@Auth() auth: StaffAuth, @Filters(pageQuery) query: z.infer<typeof pageQuery>) {
    const keys = keyset(auditLog.createdAt, auditLog.id, 'desc', query);
    return this.db.tenant(auth.companyId, async (tx) => {
      const rows = await tx
        .select({ log: auditLog, sortKey: keys.sortKey })
        .from(auditLog)
        .where(keys.where)
        .orderBy(...keys.orderBy)
        .limit(keys.limit);
      const page = keys.page(rows, (row) => row.log.id);
      return { ...page, items: page.items.map(({ log: { companyId: _c, ...log } }) => log) };
    });
  }
}
