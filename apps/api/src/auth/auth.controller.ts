import { Controller, Get, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  acceptInviteInput,
  emailInput,
  loginInput,
  PERMISSIONS,
  can,
  PLAN_LIMITS,
  resetInput,
  signupInput,
  tokenInput,
  totpInput,
  type Permission,
} from '@fip/core';
import { eq } from 'drizzle-orm';
import type { Response } from 'express';
import { z } from 'zod';
import { Auth, checkCsrf, COOKIES, cookiesOf, Public, Staff, type AppRequest, type StaffAuth } from '../common/auth';
import { randomToken } from '../common/crypto';
import { Input } from '../common/zod';
import { CONFIG, type Config } from '../config';
import { Db, one } from '../db/db';
import { company } from '../db/schema';
import { AuthService, type TokenPair } from './auth.service';

const challengeInput = z.object({ challengeToken: z.string().max(2000) });
const verifyInput = challengeInput.extend(totpInput.shape);
const refreshInput = z.object({ refreshToken: z.string().max(200).optional() });
const deleteInput = z.object({ password: z.string().min(1).max(200) });

/** The phone keeps its tokens in the Keychain or Keystore. Browsers get httpOnly cookies and never see them. */
const isMobile = (req: AppRequest) => req.headers['x-client'] === 'mobile';
const clientOf = (req: AppRequest) => ({
  ip: req.ip ?? '',
  userAgent: req.headers['user-agent'] ?? '',
  mobile: isMobile(req),
});

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(Db) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  private deliver(req: AppRequest, res: Response, tokens: TokenPair) {
    if (isMobile(req)) return { status: 'ok', ...tokens };
    const base = { secure: this.config.WEB_URL.startsWith('https'), sameSite: 'lax' as const, path: '/' };
    res.cookie(COOKIES.access, tokens.accessToken, { ...base, httpOnly: true, maxAge: 15 * 60_000 });
    res.cookie(COOKIES.refresh, tokens.refreshToken, {
      ...base,
      httpOnly: true,
      sameSite: 'strict',
      path: '/api/v1/auth',
      maxAge: 60 * 86_400_000,
    });
    res.cookie(COOKIES.csrf, cookiesOf(req)[COOKIES.csrf] ?? randomToken(), { ...base, maxAge: 60 * 86_400_000 });
    return { status: 'ok' };
  }

  @Public()
  @Post('signup')
  @HttpCode(202)
  async signup(@Input(signupInput) body: z.infer<typeof signupInput>, @Req() req: AppRequest) {
    await this.auth.signup(body, clientOf(req));
    return { status: 'verify_email' };
  }

  @Public()
  @Post('verify-email')
  @HttpCode(204)
  verifyEmail(@Input(tokenInput) body: z.infer<typeof tokenInput>) {
    return this.auth.verifyEmail(body.token);
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(
    @Input(loginInput) body: z.infer<typeof loginInput>,
    @Req() req: AppRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.auth.login(body.email, body.password, clientOf(req));
    return result.status === 'ok' ? this.deliver(req, res, result) : result;
  }

  @Public()
  @Post('2fa/setup')
  @HttpCode(200)
  setup(@Input(challengeInput) body: z.infer<typeof challengeInput>) {
    return this.auth.setupTotp(body.challengeToken);
  }

  @Public()
  @Post('2fa/verify')
  @HttpCode(200)
  async verify(
    @Input(verifyInput) body: z.infer<typeof verifyInput>,
    @Req() req: AppRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.deliver(req, res, await this.auth.verifyTotp(body.challengeToken, body.code, clientOf(req)));
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  async refresh(
    @Input(refreshInput) body: z.infer<typeof refreshInput>,
    @Req() req: AppRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (!isMobile(req)) checkCsrf(req);
    const token = isMobile(req) ? body.refreshToken : cookiesOf(req)[COOKIES.refresh];
    return this.deliver(req, res, await this.auth.refresh(token ?? ''));
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  async logout(
    @Input(refreshInput) body: z.infer<typeof refreshInput>,
    @Req() req: AppRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (!isMobile(req)) checkCsrf(req);
    await this.auth.logout(isMobile(req) ? body.refreshToken : cookiesOf(req)[COOKIES.refresh]);
    res.clearCookie(COOKIES.access, { path: '/' });
    res.clearCookie(COOKIES.refresh, { path: '/api/v1/auth' });
  }

  @Public()
  @Post('password/forgot')
  @HttpCode(202)
  async forgot(@Input(emailInput) body: z.infer<typeof emailInput>, @Req() req: AppRequest) {
    await this.auth.forgotPassword(body.email, clientOf(req));
    return { status: 'sent' };
  }

  @Public()
  @Post('password/reset')
  @HttpCode(204)
  reset(@Input(resetInput) body: z.infer<typeof resetInput>, @Req() req: AppRequest) {
    return this.auth.resetPassword(body.token, body.password, clientOf(req));
  }

  @Public()
  @Post('invite/accept')
  @HttpCode(204)
  accept(@Input(acceptInviteInput) body: z.infer<typeof acceptInviteInput>, @Req() req: AppRequest) {
    return this.auth.acceptInvite(body, clientOf(req));
  }

  @Staff()
  @Get('me')
  async me(@Auth() auth: StaffAuth) {
    const row = one(
      await this.db.tenant(auth.companyId, (tx) => tx.select().from(company).where(eq(company.id, auth.companyId))),
    );
    return {
      id: auth.id,
      name: auth.name,
      role: auth.role,
      permissions: (Object.keys(PERMISSIONS) as Permission[]).filter((p) => can(auth.role, p)),
      company: { id: row.id, name: row.name, timezone: row.timezone },
      plan: { key: row.plan, ...PLAN_LIMITS[row.plan], status: row.subscriptionStatus, trialEndsAt: row.trialEndsAt },
      readOnly: auth.readOnly,
    };
  }

  @Staff(undefined, { whileReadOnly: true })
  @Post('delete-account')
  @HttpCode(204)
  remove(@Auth() auth: StaffAuth, @Input(deleteInput) body: z.infer<typeof deleteInput>) {
    return this.auth.deleteAccount(auth, body.password);
  }
}
