import {
  Inject,
  Injectable,
  SetMetadata,
  createParamDecorator,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { accessMode, can, PLAN_LIMITS, type Permission, type Plan, type Role } from '@fip/core';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { parse as parseCookies } from 'cookie';
import type { Request } from 'express';
import { jwtVerify, SignJWT } from 'jose';
import { Redis } from 'ioredis';
import { CONFIG, type Config } from '../config';
import { Db } from '../db/db';
import { appUser, company, portalUser, session } from '../db/schema';
import { safeEqual, sha256 } from './crypto';
import type { Actor } from './audit';
import { forbidden, Problem } from './errors';

export interface StaffAuth extends Actor {
  kind: 'staff';
  id: string;
  role: Role;
  sessionId: string;
  plan: Plan;
  readOnly: boolean;
}
export interface PortalAuth extends Actor {
  kind: 'portal';
  id: string;
  email: string;
  sessionId: string;
  plan: Plan;
}
export type AppRequest = Request & { id: string; auth?: StaffAuth | PortalAuth; rawBody?: Buffer };

export const COOKIES = { access: 'fip_at', refresh: 'fip_rt', csrf: 'fip_csrf', portal: 'fip_pt' } as const;
export const cookiesOf = (req: Request): Record<string, string | undefined> => parseCookies(req.headers.cookie ?? '');

const RULE = 'fip:access';
type Access =
  { kind: 'public' } | { kind: 'portal' } | { kind: 'staff'; permission?: Permission; whileReadOnly?: boolean };
export const Public = () => SetMetadata(RULE, { kind: 'public' } satisfies Access);
export const Portal = () => SetMetadata(RULE, { kind: 'portal' } satisfies Access);
/** Any signed-in member of the company, or only the roles that hold a permission. */
export const Staff = (permission?: Permission, options: { whileReadOnly?: boolean } = {}) =>
  SetMetadata(RULE, { kind: 'staff', permission, ...options } satisfies Access);
export const Auth = createParamDecorator(
  (_: unknown, context: ExecutionContext) => context.switchToHttp().getRequest<AppRequest>().auth,
);

export function requirePlan(
  plan: Plan,
  feature: 'calendarAndAgreements' | 'portalQuoteApproval' | 'portalMultiSite' | 'customBranding',
) {
  if (!PLAN_LIMITS[plan][feature])
    throw new Problem(
      402,
      'plan_limit',
      `The ${PLAN_LIMITS[plan].name} plan does not include this. Upgrade in Settings, Plan and billing.`,
    );
}

@Injectable()
export class Tokens {
  private readonly key: Uint8Array;
  constructor(@Inject(CONFIG) config: Config) {
    this.key = new TextEncoder().encode(config.JWT_SECRET);
  }
  issue(type: 'access' | 'challenge', claims: Record<string, string>, ttl: string): Promise<string> {
    return new SignJWT(claims)
      .setProtectedHeader({ alg: 'HS256' })
      .setAudience(type)
      .setIssuedAt()
      .setExpirationTime(ttl)
      .sign(this.key);
  }
  async read(type: 'access' | 'challenge', token: string): Promise<Record<string, string>> {
    try {
      const { payload } = await jwtVerify(token, this.key, { audience: type, algorithms: ['HS256'] });
      return payload as Record<string, string>;
    } catch {
      throw new Problem(401, 'unauthenticated', 'Sign in to continue');
    }
  }
}

/** Counts requests in one-minute windows, shared by every API process. */
@Injectable()
export class RateLimit {
  constructor(@Inject(Redis) private readonly redis: Redis) {}
  async hit(key: string, limit: number, seconds = 60): Promise<void> {
    const window = Math.floor(Date.now() / 1000 / seconds);
    const name = `rl:${key}:${window}`;
    const [[, count]] = (await this.redis.multi().incr(name).expire(name, seconds).exec()) as [[null, number]];
    if (count > limit) {
      const retryAfter = seconds - (Math.floor(Date.now() / 1000) % seconds);
      throw new Problem(429, 'rate_limited', `Too many attempts. Try again in ${retryAfter} seconds.`, { retryAfter });
    }
  }
}

/**
 * The one place that decides who is calling, for which company, and whether the role allows it. A route without an
 * access rule is refused, so forgetting the decorator closes a route instead of opening it.
 */
@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(Tokens) private readonly tokens: Tokens,
    @Inject(Db) private readonly db: Db,
    @Inject(RateLimit) private readonly limits: RateLimit,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AppRequest>();
    const rule = this.reflector.getAllAndOverride<Access | undefined>(RULE, [context.getHandler(), context.getClass()]);
    if (!rule) throw forbidden('This address has no access rule');
    if (rule.kind === 'public') {
      await this.limits.hit(`ip:${req.ip}`, this.config.RATE_LIMIT_PER_MINUTE);
      return true;
    }
    const auth = rule.kind === 'portal' ? await this.portal(req) : await this.staff(req);
    await this.limits.hit(`user:${auth.id}`, this.config.RATE_LIMIT_PER_MINUTE);
    req.auth = auth;
    if (rule.kind === 'staff' && auth.kind === 'staff') {
      if (rule.permission && !can(auth.role, rule.permission)) throw forbidden();
      const changes = !['GET', 'HEAD'].includes(req.method);
      if (changes && auth.readOnly && !rule.whileReadOnly)
        throw new Problem(
          402,
          'read_only',
          'Your trial or subscription has ended, so the account is read-only. Your records are safe. Choose a plan to continue.',
        );
    }
    return true;
  }

  private async staff(req: AppRequest): Promise<StaffAuth> {
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    const token = bearer ?? cookiesOf(req)[COOKIES.access];
    if (!token) throw new Problem(401, 'unauthenticated', 'Sign in to continue');
    if (!bearer) checkCsrf(req);
    const claims = await this.tokens.read('access', token);
    const row = await this.db.tenant(claims.cid!, async (tx) => {
      const [found] = await tx
        .select({
          name: appUser.name,
          role: appUser.role,
          plan: company.plan,
          status: company.subscriptionStatus,
          trialEndsAt: company.trialEndsAt,
          pastDueSince: company.pastDueSince,
        })
        .from(session)
        .innerJoin(appUser, eq(appUser.id, session.userId))
        .innerJoin(company, eq(company.id, session.companyId))
        .where(
          and(
            eq(session.id, claims.sid!),
            eq(appUser.id, claims.sub!),
            eq(appUser.active, true),
            isNull(session.revokedAt),
          ),
        );
      return found;
    });
    if (!row) throw new Problem(401, 'unauthenticated', 'This session has ended. Sign in again.');
    const mode = accessMode(
      { status: row.status, trialEndsAt: row.trialEndsAt, pastDueSince: row.pastDueSince },
      new Date(),
    );
    return {
      kind: 'staff',
      companyId: claims.cid!,
      id: claims.sub!,
      sessionId: claims.sid!,
      name: row.name,
      role: row.role,
      plan: row.plan,
      readOnly: mode === 'read_only',
      ip: req.ip ?? '',
    };
  }

  private async portal(req: AppRequest): Promise<PortalAuth> {
    const token = cookiesOf(req)[COOKIES.portal];
    const [id, secret] = token?.split('.') ?? [];
    if (!id || !secret || !/^[0-9a-f-]{36}$/.test(id)) throw new Problem(401, 'unauthenticated', 'Sign in to continue');
    checkCsrf(req);
    const row = await this.db.system(async (tx) => {
      const [found] = await tx
        .select({ session, user: portalUser, plan: company.plan })
        .from(session)
        .innerJoin(portalUser, eq(portalUser.id, session.portalUserId))
        .innerJoin(company, eq(company.id, session.companyId))
        .where(and(eq(session.id, id), isNull(session.revokedAt), sql`${session.expiresAt} > now()`));
      return found;
    });
    if (!row || !safeEqual(row.session.secretHash, sha256(secret)))
      throw new Problem(401, 'unauthenticated', 'Sign in to continue');
    return {
      kind: 'portal',
      companyId: row.session.companyId,
      id: row.user.id,
      name: row.user.name,
      email: row.user.email,
      sessionId: id,
      plan: row.plan,
      ip: req.ip ?? '',
    };
  }
}

/** Double-submit token. Only pages on our own origin can read the cookie and repeat it in the header. */
export function checkCsrf(req: Request): void {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
  const cookie = cookiesOf(req)[COOKIES.csrf];
  const header = req.headers['x-csrf-token'];
  if (!cookie || typeof header !== 'string' || !safeEqual(cookie, header))
    throw new Problem(403, 'csrf', 'This page is out of date. Reload it and try again.');
}
