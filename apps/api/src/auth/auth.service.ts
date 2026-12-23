import { Inject, Injectable } from '@nestjs/common';
import { hash, verify } from '@node-rs/argon2';
import { APP_NAME, DEFAULT_RULE_SET, requiresTotp, TRIAL_DAYS, type Role } from '@fip/core';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { generateSecret, generateURI, verify as verifyTotp } from 'otplib';
import QRCode from 'qrcode';
import { audit } from '../common/audit';
import { RateLimit, Tokens } from '../common/auth';
import { decrypt, deriveNext, encrypt, randomToken, safeEqual, sha256 } from '../common/crypto';
import { Problem } from '../common/errors';
import { CONFIG, type Config } from '../config';
import { Db, isUniqueViolation, one, type Tx } from '../db/db';
import { appUser, authToken, company, ruleSet, ruleSetVersion, session } from '../db/schema';
import { JobQueue } from '../jobs/queue';

/** OWASP's recommended Argon2id settings: 19 MiB, 2 passes. */
const ARGON = { memoryCost: 19_456, timeCost: 2, parallelism: 1 };
const REFRESH_DAYS = 60;
/** How long the replaced refresh token still works, for when the answer with the new one got lost. */
const GRACE = { browser: 60_000, mobile: 3 * 86_400_000 };
const MAX_FAILURES = 5;

type User = typeof appUser.$inferSelect;
export interface TokenPair {
  accessToken: string;
  refreshToken: string;
}
export type LoginResult =
  { status: 'totp_required' | 'totp_setup'; challengeToken: string } | ({ status: 'ok' } & TokenPair);
interface Client {
  ip: string;
  userAgent: string;
  mobile: boolean;
}

@Injectable()
export class AuthService {
  /** Checked when the email is unknown, so both answers take the same time. */
  private readonly decoy = hash(randomToken(), ARGON);

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(Tokens) private readonly tokens: Tokens,
    @Inject(JobQueue) private readonly jobs: JobQueue,
    @Inject(RateLimit) private readonly limits: RateLimit,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  async signup(
    input: { companyName: string; name: string; email: string; password: string; timezone: string },
    client: Client,
  ) {
    await this.limits.hit(`signup:${client.ip}`, 10, 3600);
    const passwordHash = await hash(input.password, ARGON);
    try {
      const token = await this.db.system(async (tx) => {
        const created = one(
          await tx
            .insert(company)
            .values({
              name: input.companyName,
              email: input.email,
              timezone: input.timezone,
              trialEndsAt: new Date(Date.now() + TRIAL_DAYS * 86_400_000),
            })
            .returning(),
        );
        const rules = one(
          await tx
            .insert(ruleSet)
            .values({ companyId: created.id, ...DEFAULT_RULE_SET })
            .returning(),
        );
        await tx
          .insert(ruleSetVersion)
          .values({ companyId: created.id, ruleSetId: rules.id, version: 1, ...DEFAULT_RULE_SET, changedBy: 'System' });
        await tx.update(company).set({ defaultRuleSetId: rules.id }).where(eq(company.id, created.id));
        const user = one(
          await tx
            .insert(appUser)
            .values({ companyId: created.id, email: input.email, name: input.name, role: 'owner', passwordHash })
            .returning(),
        );
        await audit(tx, { companyId: created.id, id: user.id, name: user.name, ip: client.ip }, 'company.signed_up', {
          type: 'company',
          id: created.id,
        });
        return this.createToken(tx, user, 'verify_email', 48);
      });
      await this.jobs.mail({
        to: [input.email],
        subject: `Confirm your email for ${APP_NAME}`,
        lines: [
          `Hi ${input.name},`,
          `Confirm this address to start your ${TRIAL_DAYS}-day trial for ${input.companyName}.`,
        ],
        action: { label: 'Confirm email', url: `${this.config.WEB_URL}/verify-email#${token}` },
      });
    } catch (error) {
      if (!isUniqueViolation(error, 'app_user_email_unique')) throw error;
      // The page gives the same answer either way, so it does not reveal who has an account.
      await this.jobs.mail({
        to: [input.email],
        subject: `You already have a ${APP_NAME} account`,
        lines: [
          'Someone, probably you, tried to sign up with this address. You already have an account, so sign in instead.',
        ],
        action: { label: 'Sign in', url: `${this.config.WEB_URL}/login` },
      });
    }
  }

  async createToken(
    tx: Tx,
    user: { id: string; companyId: string },
    kind: 'verify_email' | 'reset_password' | 'invite',
    hours: number,
  ) {
    const token = randomToken();
    await tx.insert(authToken).values({
      companyId: user.companyId,
      kind,
      tokenHash: sha256(token),
      userId: user.id,
      expiresAt: new Date(Date.now() + hours * 3_600_000),
    });
    return token;
  }

  private async useToken(tx: Tx, kind: 'verify_email' | 'reset_password' | 'invite', token: string): Promise<User> {
    const [used] = await tx
      .update(authToken)
      .set({ usedAt: new Date() })
      .where(
        and(
          eq(authToken.tokenHash, sha256(token)),
          eq(authToken.kind, kind),
          isNull(authToken.usedAt),
          sql`${authToken.expiresAt} > now()`,
        ),
      )
      .returning();
    const [user] = used?.userId ? await tx.select().from(appUser).where(eq(appUser.id, used.userId)) : [];
    if (!user || user.deletedAt)
      throw new Problem(410, 'link_expired', 'This link has expired or was already used. Ask for a new one.');
    return user;
  }

  async verifyEmail(token: string) {
    await this.db.system(async (tx) => {
      const user = await this.useToken(tx, 'verify_email', token);
      await tx.update(appUser).set({ emailVerifiedAt: new Date() }).where(eq(appUser.id, user.id));
    });
  }

  async acceptInvite(input: { token: string; name: string; password: string }, client: Client) {
    const passwordHash = await hash(input.password, ARGON);
    await this.db.system(async (tx) => {
      const user = await this.useToken(tx, 'invite', input.token);
      if (!user.active) throw new Problem(410, 'link_expired', 'This invitation is no longer valid.');
      await tx
        .update(appUser)
        .set({ name: input.name, passwordHash, emailVerifiedAt: new Date() })
        .where(eq(appUser.id, user.id));
      await audit(
        tx,
        { companyId: user.companyId, id: user.id, name: input.name, ip: client.ip },
        'user.accepted_invite',
        { type: 'user', id: user.id },
      );
    });
  }

  async forgotPassword(email: string, client: Client) {
    await this.limits.hit(`forgot:${client.ip}`, 10, 3600);
    await this.limits.hit(`forgot:${email}`, 5, 3600);
    const token = await this.db.system(async (tx) => {
      const [user] = await tx
        .select()
        .from(appUser)
        .where(and(eq(appUser.email, email), eq(appUser.active, true)));
      return user?.passwordHash ? this.createToken(tx, user, 'reset_password', 1) : null;
    });
    if (token)
      await this.jobs.mail({
        to: [email],
        subject: `Reset your ${APP_NAME} password`,
        lines: ['Use this link within an hour to choose a new password. If you did not ask for it, ignore this email.'],
        action: { label: 'Choose a new password', url: `${this.config.WEB_URL}/reset-password#${token}` },
      });
  }

  /** Signs out every device. The second factor stays on, so a stolen mailbox alone is not enough. */
  async resetPassword(token: string, password: string, client: Client) {
    const passwordHash = await hash(password, ARGON);
    await this.db.system(async (tx) => {
      const user = await this.useToken(tx, 'reset_password', token);
      await tx
        .update(appUser)
        .set({ passwordHash, failedLogins: 0, lockedUntil: null, emailVerifiedAt: user.emailVerifiedAt ?? new Date() })
        .where(eq(appUser.id, user.id));
      await tx
        .update(session)
        .set({ revokedAt: new Date() })
        .where(and(eq(session.userId, user.id), isNull(session.revokedAt)));
      await audit(
        tx,
        { companyId: user.companyId, id: user.id, name: user.name, ip: client.ip },
        'user.password_reset',
        { type: 'user', id: user.id },
      );
    });
  }

  async login(email: string, password: string, client: Client): Promise<LoginResult> {
    await this.limits.hit(`login:${client.ip}`, 30);
    const wrong = new Problem(401, 'bad_credentials', 'The email or password is not right.');
    const [user] = await this.db.system((tx) => tx.select().from(appUser).where(eq(appUser.email, email)));
    if (!user?.passwordHash || !user.active) {
      await verify(await this.decoy, password);
      throw wrong;
    }
    if (user.lockedUntil && user.lockedUntil > new Date())
      throw new Problem(429, 'locked', 'Too many wrong passwords. Wait a few minutes or reset your password.', {
        retryAfter: Math.ceil((user.lockedUntil.getTime() - Date.now()) / 1000),
      });
    if (!(await verify(user.passwordHash, password))) {
      await this.failed(user, client, 'wrong password');
      throw wrong;
    }
    if (!user.emailVerifiedAt) {
      const token = await this.db.system((tx) => this.createToken(tx, user, 'verify_email', 48));
      await this.jobs.mail({
        to: [user.email],
        subject: `Confirm your email for ${APP_NAME}`,
        lines: ['Confirm this address to sign in.'],
        action: { label: 'Confirm email', url: `${this.config.WEB_URL}/verify-email#${token}` },
      });
      throw new Problem(403, 'email_not_verified', 'Confirm your email first. We just sent you a new link.');
    }
    if (user.totpEnabled || requiresTotp(user.role)) {
      const challengeToken = await this.tokens.issue('challenge', { sub: user.id, cid: user.companyId }, '10m');
      return { status: user.totpEnabled ? 'totp_required' : 'totp_setup', challengeToken };
    }
    return { status: 'ok', ...(await this.startSession(user, client)) };
  }

  /** Each failure after the fifth doubles the wait: 1 minute, 2, 4 and so on up to an hour. */
  private async failed(user: User, client: Client, why: string) {
    await this.db.tenant(user.companyId, async (tx) => {
      const { failures } = one(
        await tx
          .update(appUser)
          .set({ failedLogins: sql`${appUser.failedLogins} + 1` })
          .where(eq(appUser.id, user.id))
          .returning({ failures: appUser.failedLogins }),
      );
      if (failures >= MAX_FAILURES) {
        const minutes = Math.min(60, 2 ** (failures - MAX_FAILURES));
        await tx
          .update(appUser)
          .set({ lockedUntil: new Date(Date.now() + minutes * 60_000) })
          .where(eq(appUser.id, user.id));
      }
      await audit(
        tx,
        { companyId: user.companyId, id: user.id, name: user.name, ip: client.ip },
        'user.sign_in_failed',
        { type: 'user', id: user.id, after: { why } },
      );
    });
  }

  private async challenged(challengeToken: string): Promise<User> {
    const claims = await this.tokens.read('challenge', challengeToken);
    const [user] = await this.db.tenant(claims.cid!, (tx) =>
      tx
        .select()
        .from(appUser)
        .where(and(eq(appUser.id, claims.sub!), eq(appUser.active, true))),
    );
    if (!user) throw new Problem(401, 'unauthenticated', 'Sign in to continue');
    return user;
  }

  async setupTotp(challengeToken: string) {
    const user = await this.challenged(challengeToken);
    if (user.totpEnabled) throw new Problem(409, 'totp_enabled', 'Two-factor sign-in is already on.');
    const secret = generateSecret();
    await this.db.tenant(user.companyId, (tx) =>
      tx
        .update(appUser)
        .set({ totpSecret: encrypt(this.config.ENCRYPTION_KEY, secret) })
        .where(eq(appUser.id, user.id)),
    );
    const uri = generateURI({ issuer: APP_NAME, label: user.email, secret });
    return { secret, qrCode: await QRCode.toDataURL(uri, { margin: 1, width: 220 }) };
  }

  async verifyTotp(challengeToken: string, code: string, client: Client): Promise<TokenPair> {
    const user = await this.challenged(challengeToken);
    if (user.lockedUntil && user.lockedUntil > new Date())
      throw new Problem(429, 'locked', 'Too many wrong codes. Wait a few minutes.');
    if (!user.totpSecret) throw new Problem(409, 'totp_setup', 'Set up two-factor sign-in first.');
    const result = await verifyTotp({
      secret: decrypt(this.config.ENCRYPTION_KEY, user.totpSecret),
      token: code,
      epochTolerance: 30,
    });
    const step = result.valid && 'timeStep' in result ? result.timeStep : 0;
    // Moving the step forward in one statement means the same code cannot be used twice, even at the same moment.
    const accepted =
      result.valid &&
      (
        await this.db.tenant(user.companyId, (tx) =>
          tx
            .update(appUser)
            .set({ totpEnabled: true, totpLastStep: step })
            .where(and(eq(appUser.id, user.id), sql`${appUser.totpLastStep} < ${step}`))
            .returning({ id: appUser.id }),
        )
      ).length === 1;
    if (!accepted) {
      await this.failed(user, client, 'wrong 2FA code');
      throw new Problem(401, 'bad_code', 'That code is not right. Wait for the next one and try again.');
    }
    return this.startSession(user, client);
  }

  private async startSession(user: User, client: Client): Promise<TokenPair> {
    const secret = randomToken();
    const id = await this.db.tenant(user.companyId, async (tx) => {
      const created = one(
        await tx
          .insert(session)
          .values({
            companyId: user.companyId,
            userId: user.id,
            secretHash: sha256(secret),
            userAgent: client.userAgent.slice(0, 200),
            mobile: client.mobile,
            expiresAt: new Date(Date.now() + REFRESH_DAYS * 86_400_000),
          })
          .returning({ id: session.id }),
      );
      await tx.update(appUser).set({ failedLogins: 0, lockedUntil: null }).where(eq(appUser.id, user.id));
      await audit(tx, { companyId: user.companyId, id: user.id, name: user.name, ip: client.ip }, 'user.signed_in', {
        type: 'user',
        id: user.id,
      });
      return created.id;
    });
    return { accessToken: await this.accessToken(user, id), refreshToken: `${id}.${secret}` };
  }

  private accessToken(user: { id: string; companyId: string }, sessionId: string) {
    return this.tokens.issue('access', { sub: user.id, cid: user.companyId, sid: sessionId }, '15m');
  }

  /** Rotates the refresh token. An old token that comes back later means it was copied, so the session ends. */
  async refresh(refreshToken: string): Promise<TokenPair> {
    const ended = new Problem(401, 'unauthenticated', 'Your session has ended. Sign in again.');
    const [id, secret] = refreshToken.split('.');
    if (!id || !secret || !/^[0-9a-f-]{36}$/.test(id)) throw ended;
    const given = sha256(secret);
    // Derived from the old token, so two tabs that refresh at the same moment both get the same new one.
    const next = deriveNext(this.config.JWT_SECRET, refreshToken);
    const outcome = await this.db.system(async (tx) => {
      const [row] = await tx.select().from(session).where(eq(session.id, id)).for('update');
      if (!row?.userId || row.revokedAt || row.expiresAt < new Date()) return null;
      const current = safeEqual(row.secretHash, given);
      const justReplaced =
        row.previousHash !== null &&
        safeEqual(row.previousHash, given) &&
        Date.now() - row.rotatedAt.getTime() < (row.mobile ? GRACE.mobile : GRACE.browser);
      if (!current && !justReplaced) {
        await tx.update(session).set({ revokedAt: new Date() }).where(eq(session.id, id));
        await audit(tx, { companyId: row.companyId, id: row.userId, name: 'System' }, 'session.reuse_detected', {
          type: 'session',
          id,
        });
        return null;
      }
      const [user] = await tx
        .select()
        .from(appUser)
        .where(and(eq(appUser.id, row.userId), eq(appUser.active, true)));
      if (!user) return null;
      if (current)
        await tx
          .update(session)
          .set({
            secretHash: sha256(next),
            previousHash: given,
            rotatedAt: new Date(),
            expiresAt: new Date(Date.now() + REFRESH_DAYS * 86_400_000),
          })
          .where(eq(session.id, id));
      return user;
    });
    if (!outcome) throw ended;
    return { accessToken: await this.accessToken(outcome, id), refreshToken: `${id}.${next}` };
  }

  async logout(refreshToken: string | undefined) {
    const id = refreshToken?.split('.')[0];
    if (!id || !/^[0-9a-f-]{36}$/.test(id)) return;
    const secret = refreshToken!.split('.')[1] ?? '';
    await this.db.system((tx) =>
      tx
        .update(session)
        .set({ revokedAt: new Date() })
        .where(and(eq(session.id, id), eq(session.secretHash, sha256(secret)))),
    );
  }

  /** Frees the email and removes personal data. The name stays on past inspections, which are locked records. */
  async deleteAccount(
    auth: { companyId: string; id: string; name: string; role: Role; ip?: string },
    password: string,
  ) {
    await this.limits.hit(`delete:${auth.id}`, 5);
    await this.db.tenant(auth.companyId, async (tx) => {
      const [user] = await tx.select().from(appUser).where(eq(appUser.id, auth.id));
      if (!user?.passwordHash || !(await verify(user.passwordHash, password)))
        throw new Problem(403, 'bad_credentials', 'The password is not right.');
      if (user.role === 'owner') {
        // Locks the owner rows, so two owners cannot both leave at once.
        const owners = await tx
          .select({ id: appUser.id })
          .from(appUser)
          .where(and(eq(appUser.role, 'owner'), eq(appUser.active, true)))
          .for('update');
        if (owners.length === 1)
          throw new Problem(
            409,
            'last_owner',
            'You are the only owner. Make someone else an owner first, or contact support to close the company.',
          );
      }
      await tx
        .update(appUser)
        .set({
          email: `deleted-${user.id}@invalid`,
          name: 'Deleted user',
          passwordHash: null,
          totpSecret: null,
          totpEnabled: false,
          active: false,
          deletedAt: new Date(),
        })
        .where(eq(appUser.id, user.id));
      await tx
        .update(session)
        .set({ revokedAt: new Date() })
        .where(and(eq(session.userId, user.id), isNull(session.revokedAt)));
      await audit(tx, auth, 'user.deleted_account', { type: 'user', id: user.id });
    });
  }
}
