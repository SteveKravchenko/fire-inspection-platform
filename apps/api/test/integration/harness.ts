import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { OperationInput, OperationType, PullResponse, PushResponse } from '@fip/core';
import { generate } from 'otplib';
import { createApp } from '../../src/app';
import { loadConfig, type Config } from '../../src/config';
import { Db } from '../../src/db/db';
import { Mailer } from '../../src/jobs/mailer';
import type { Mail } from '../../src/jobs/queue';
import { JobWorker } from '../../src/jobs/worker';
import { TEST_DATABASE_URL } from './setup';

export interface Reply<T = any> {
  status: number;
  body: T;
  headers: Headers;
}
export type Call = <T = any>(
  method: string,
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
) => Promise<Reply<T>>;

export const PASSWORD = 'correct horse battery';
export const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

export class Api {
  readonly outbox: Mail[] = [];
  url = '';
  private constructor(
    readonly app: NestExpressApplication,
    readonly db: Db,
    readonly config: Config,
  ) {}

  static async start(env: Record<string, string> = {}): Promise<Api> {
    const config = loadConfig({
      NODE_ENV: 'test',
      DATABASE_URL: TEST_DATABASE_URL,
      REDIS_URL: process.env.REDIS_URL,
      QUEUE_PREFIX: `test-${randomUUID()}`,
      STORAGE_DIR: await mkdtemp(join(tmpdir(), 'fip-')),
      CHROMIUM_PATH: process.env.CHROMIUM_PATH,
      LOG_LEVEL: 'silent',
      RATE_LIMIT_PER_MINUTE: '100000',
      ...env,
    });
    const app = await createApp(config);
    const api = new Api(app, app.get(Db), config);
    app.get(Mailer).send = async (mail: Mail) => void api.outbox.push(mail);
    await app.listen(0, '127.0.0.1');
    api.url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    config.API_URL = api.url;
    await app.get(JobWorker).start();
    return api;
  }
  stop() {
    return this.app.close();
  }

  client(token?: string): Call {
    return async (method, path, body, headers = {}) => {
      const res = await fetch(`${this.url}/api/v1${path}`, {
        method,
        headers: {
          'x-client': 'mobile',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const type = res.headers.get('content-type') ?? '';
      return {
        status: res.status,
        headers: res.headers,
        body: /json/.test(type) ? await res.json() : Buffer.from(await res.arrayBuffer()),
      };
    };
  }

  async mail(match: (mail: Mail) => boolean, timeout = 15_000): Promise<Mail> {
    return until(() => this.outbox.find(match), timeout, 'an email');
  }
  async tokenFrom(to: string, subject: RegExp): Promise<string> {
    const mail = await this.mail((m) => m.to.includes(to) && subject.test(m.subject) && m.action !== undefined);
    this.outbox.splice(this.outbox.indexOf(mail), 1);
    return mail.action!.url.split('#')[1]!;
  }

  /** Signs up a company the way a person does: email link, then TOTP set-up. */
  async company(name = 'Acme Fire'): Promise<Member> {
    const call = this.client();
    const email = `${randomUUID()}@example.com`;
    await expectOk(
      call('POST', '/auth/signup', {
        companyName: name,
        name: 'Olivia Owner',
        email,
        password: PASSWORD,
        timezone: 'America/New_York',
        acceptTerms: true,
      }),
    );
    await expectOk(call('POST', '/auth/verify-email', { token: await this.tokenFrom(email, /Confirm/) }));
    return this.signIn(email);
  }
  async signIn(email: string, password = PASSWORD, secret?: string): Promise<Member> {
    const call = this.client();
    const login = await expectOk(call('POST', '/auth/login', { email, password }));
    let tokens = login.body;
    if (login.body.status === 'totp_setup')
      secret = (await expectOk(call('POST', '/auth/2fa/setup', { challengeToken: login.body.challengeToken }))).body
        .secret as string;
    if (login.body.status !== 'ok')
      tokens = (
        await expectOk(
          call('POST', '/auth/2fa/verify', {
            challengeToken: login.body.challengeToken,
            code: await generate({ secret: secret! }),
          }),
        )
      ).body;
    const me = (await expectOk(this.client(tokens.accessToken)('GET', '/auth/me'))).body;
    return {
      api: this,
      email,
      secret,
      ...tokens,
      call: this.client(tokens.accessToken),
      id: me.id,
      companyId: me.company.id,
    };
  }
  async member(owner: Member, role: 'office' | 'technician' | 'owner', name: string): Promise<Member> {
    const email = `${randomUUID()}@example.com`;
    await expectOk(
      owner.call('POST', '/users', {
        email,
        name,
        role,
        licenseNumber: `LIC-${name.length}`,
        licenseExpiresOn: '2030-01-01',
      }),
    );
    await expectOk(
      this.client()('POST', '/auth/invite/accept', {
        token: await this.tokenFrom(email, /invited/),
        name,
        password: PASSWORD,
      }),
    );
    return this.signIn(email);
  }
}
export interface Member {
  api: Api;
  id: string;
  companyId: string;
  email: string;
  secret?: string;
  accessToken: string;
  refreshToken: string;
  call: Call;
}

export async function until<T>(
  probe: () => T | undefined | null | false | Promise<T | undefined | null | false>,
  timeout = 15_000,
  what = 'a condition',
): Promise<T> {
  for (const end = Date.now() + timeout; ;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((done) => setTimeout(done, 40));
  }
}
export async function expectOk<T>(reply: Promise<Reply<T>>): Promise<Reply<T>> {
  const result = await reply;
  if (result.status >= 300) throw new Error(`Unexpected ${result.status}: ${JSON.stringify(result.body)}`);
  return result;
}

export async function makeSite(owner: Member, name = 'Main Street Mall') {
  const customer = (await expectOk(owner.call('POST', '/customers', { name: `${name} LLC` }))).body.id as string;
  const site = (
    await expectOk(owner.call('POST', '/sites', { customerId: customer, name, address: '1 Main St, Springfield' }))
  ).body.id as string;
  return { customer, site };
}
export const makeUnit = async (owner: Member, siteId: string, extra: Record<string, unknown> = {}) =>
  (
    await expectOk(
      owner.call('POST', '/units', {
        siteId,
        type: 'dry_chemical',
        manufacturedOn: '2024-03-01',
        inServiceOn: '2024-04-01',
        building: 'A',
        ...extra,
      }),
    )
  ).body.id as string;
export const todayIn = (zone = 'America/New_York') =>
  new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date());

/** A phone, reduced to what the server sees of it. */
export class Phone {
  readonly deviceId = randomUUID();
  cursor: string | undefined;
  constructor(readonly user: Member) {}
  op<T extends OperationType>(type: T, payload: OperationInput<T>, deviceTime = new Date()) {
    return { opId: randomUUID() as string, type, deviceTime: deviceTime.toISOString(), payload };
  }
  async push(operations: ReturnType<Phone['op']>[], sentAt = new Date()): Promise<PushResponse['results']> {
    const reply = await expectOk(
      this.user.call<PushResponse>('POST', '/sync/push', {
        protocol: 1,
        deviceId: this.deviceId,
        sentAt: sentAt.toISOString(),
        operations,
      }),
    );
    return reply.body.results;
  }
  async pull(): Promise<PullResponse> {
    const query = new URLSearchParams({ deviceId: this.deviceId, ...(this.cursor ? { cursor: this.cursor } : {}) });
    const { body } = await expectOk(this.user.call<PullResponse>('GET', `/sync/pull?${query}`));
    this.cursor = body.cursor;
    return body;
  }
  async upload(fileId: string, kind: 'photo' | 'signature' = 'photo', bytes = PIXEL) {
    const target = (
      await expectOk(
        this.user.call('POST', '/files/presign', { fileId, kind, contentType: 'image/png', sizeBytes: bytes.length }),
      )
    ).body;
    if (target.status === 'uploaded') return;
    const put = await fetch(target.url, { method: 'PUT', headers: target.headers, body: new Uint8Array(bytes) });
    if (!put.ok) throw new Error(`Upload failed: ${put.status} ${await put.text()}`);
    await expectOk(this.user.call('POST', `/files/${fileId}/complete`));
  }
}
export const passedItems = [
  { key: 'location', passed: true },
  { key: 'gauge', passed: true },
];
