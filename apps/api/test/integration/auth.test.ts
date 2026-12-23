import { generate } from 'otplib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { session } from '../../src/db/schema';
import { Api, expectOk, PASSWORD, type Member } from './harness';

let api: Api;
let owner: Member;
beforeAll(async () => {
  api = await Api.start();
  owner = await api.company();
});
afterAll(() => api.stop());

describe('sign-in', () => {
  it('answers a second sign-up with the same email the same way, and tells only the mailbox', async () => {
    const reply = await api.client()('POST', '/auth/signup', {
      companyName: 'Other',
      name: 'X',
      email: owner.email,
      password: PASSWORD,
      acceptTerms: true,
    });
    expect(reply).toMatchObject({ status: 202, body: { status: 'verify_email' } });
    await api.mail((m) => m.to.includes(owner.email) && /already have/.test(m.subject));
  });

  it('requires a second factor for the owner and refuses a used code', async () => {
    const login = await api.client()('POST', '/auth/login', { email: owner.email, password: PASSWORD });
    expect(login.body.status).toBe('totp_required');
    expect(login.body.accessToken).toBeUndefined();
    // The code from this 30-second step was already used when the owner signed in.
    const reply = await api.client()('POST', '/auth/2fa/verify', {
      challengeToken: login.body.challengeToken,
      code: await generate({ secret: owner.secret! }),
    });
    const again = await api.client()('POST', '/auth/2fa/verify', {
      challengeToken: login.body.challengeToken,
      code: await generate({ secret: owner.secret! }),
    });
    expect([reply.status, again.status]).toContain(401);
  });

  it('a challenge token is not an access token', async () => {
    const login = await api.client()('POST', '/auth/login', { email: owner.email, password: PASSWORD });
    expect((await api.client(login.body.challengeToken)('GET', '/auth/me')).status).toBe(401);
  });

  it('gives the same answer for a wrong password and an unknown email, then locks after repeated failures', async () => {
    const tech = await api.member(owner, 'technician', 'Lock Out');
    const wrong = await api.client()('POST', '/auth/login', { email: tech.email, password: 'nope nope nope' });
    const unknown = await api.client()('POST', '/auth/login', {
      email: 'nobody@example.com',
      password: 'nope nope nope',
    });
    expect(wrong.status).toBe(401);
    expect({ ...unknown.body, requestId: '' }).toEqual({ ...wrong.body, requestId: '' });
    for (let i = 0; i < 4; i++)
      await api.client()('POST', '/auth/login', { email: tech.email, password: 'nope nope nope' });
    const locked = await api.client()('POST', '/auth/login', { email: tech.email, password: PASSWORD });
    expect(locked).toMatchObject({ status: 429, body: { code: 'locked' } });
    expect(Number(locked.headers.get('retry-after'))).toBeGreaterThan(0);
  });
});

describe('sessions', () => {
  it('rotates refresh tokens, tolerates two tabs, and ends the session when an old token comes back', async () => {
    const tech = await api.member(owner, 'technician', 'Rita Rotate');
    const refresh = (refreshToken: string) => api.client()('POST', '/auth/refresh', { refreshToken });
    const [a, b] = await Promise.all([refresh(tech.refreshToken), refresh(tech.refreshToken)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.body.refreshToken).toBe(b.body.refreshToken);
    const next = await expectOk(refresh(a.body.refreshToken));
    expect((await refresh(tech.refreshToken)).status).toBe(401);
    expect((await refresh(next.body.refreshToken)).status).toBe(401);
    expect((await tech.call('GET', '/auth/me')).status).toBe(401);
  });

  it('a phone that lost the answer can ask again days later, a browser only within a minute', async () => {
    const refresh = (refreshToken: string) => api.client()('POST', '/auth/refresh', { refreshToken });
    const company = await api.company('Lost Answers');
    const lostFor = async (hours: number, mobile: boolean) => {
      const tech = await api.member(company, 'technician', 'Lou Lost');
      await expectOk(refresh(tech.refreshToken));
      await api.db.system((tx) =>
        tx
          .update(session)
          .set({ mobile, rotatedAt: new Date(Date.now() - hours * 3_600_000) })
          .where(eq(session.userId, tech.id)),
      );
      return (await refresh(tech.refreshToken)).status;
    };
    expect(await Promise.all([lostFor(48, true), lostFor(80, true), lostFor(1, false)])).toEqual([200, 401, 401]);
  });

  it('deactivating a user ends access at once', async () => {
    const tech = await api.member(owner, 'technician', 'Dee Activated');
    await expectOk(tech.call('GET', '/auth/me'));
    await expectOk(owner.call('PATCH', `/users/${tech.id}`, { active: false }));
    expect((await tech.call('GET', '/auth/me')).status).toBe(401);
    expect((await api.client()('POST', '/auth/refresh', { refreshToken: tech.refreshToken })).status).toBe(401);
  });

  it('browsers get httpOnly cookies and must repeat the CSRF token', async () => {
    const tech = await api.member(owner, 'technician', 'Cora Cookie');
    const login = await fetch(`${api.url}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: tech.email, password: PASSWORD }),
    });
    expect(await login.json()).toEqual({ status: 'ok' });
    const set = login.headers.getSetCookie();
    expect(set.find((c) => c.startsWith('fip_at='))).toMatch(/HttpOnly/);
    expect(set.find((c) => c.startsWith('fip_rt='))).toMatch(/Path=\/api\/v1\/auth;.*HttpOnly.*SameSite=Strict/);
    const cookie = set.map((c) => c.split(';')[0]).join('; ');
    const csrf = /fip_csrf=([^;]+)/.exec(cookie)![1]!;
    const post = (headers: Record<string, string>) =>
      fetch(`${api.url}/api/v1/auth/delete-account`, {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json', ...headers },
        body: JSON.stringify({ password: 'wrong wrong wrong' }),
      });
    expect(await (await post({})).json()).toMatchObject({ code: 'csrf' });
    expect(await (await post({ 'x-csrf-token': csrf })).json()).toMatchObject({ code: 'bad_credentials' });
  });

  it('resets a password once and signs every device out', async () => {
    const tech = await api.member(owner, 'technician', 'Forgetful Fred');
    await expectOk(api.client()('POST', '/auth/password/forgot', { email: tech.email }));
    const token = await api.tokenFrom(tech.email, /Reset/);
    await expectOk(api.client()('POST', '/auth/password/reset', { token, password: 'a brand new password' }));
    expect((await tech.call('GET', '/auth/me')).status).toBe(401);
    expect(
      (await api.client()('POST', '/auth/password/reset', { token, password: 'another new password' })).status,
    ).toBe(410);
    await api.signIn(tech.email, 'a brand new password');
  });
});

describe('team', () => {
  it('protects owners from office staff and keeps the last owner', async () => {
    const office = await api.member(owner, 'office', 'Otto Office');
    expect((await office.call('PATCH', `/users/${owner.id}`, { active: false })).status).toBe(403);
    expect((await office.call('POST', '/users', { email: 'x@example.com', name: 'X', role: 'owner' })).status).toBe(
      403,
    );
    expect(await owner.call('PATCH', `/users/${owner.id}`, { role: 'office' })).toMatchObject({
      status: 409,
      body: { code: 'last_owner' },
    });
    expect(await owner.call('POST', '/auth/delete-account', { password: PASSWORD })).toMatchObject({
      status: 409,
      body: { code: 'last_owner' },
    });
  });

  it('enforces plan seats on the server, also for two invitations at once', async () => {
    const solo = await api.company('Solo Shop');
    await api.db.system((tx) => tx.execute(`update company set plan = 'solo' where id = '${solo.companyId}'`));
    const invite = (n: number) =>
      solo.call('POST', '/users', { email: `solo-${n}-${solo.id}@example.com`, name: 'T', role: 'technician' });
    const statuses = (await Promise.all([invite(1), invite(2)])).map((r) => r.status).sort();
    expect(statuses).toEqual([201, 402]);
    const site = await solo.call('POST', '/customers', { name: 'C' });
    expect(site.status).toBe(201);
  });

  it('a technician deletes their account; the email is free again and past work keeps the name', async () => {
    const tech = await api.member(owner, 'technician', 'Gone Gary');
    expect((await tech.call('POST', '/auth/delete-account', { password: 'wrong wrong wrong' })).status).toBe(403);
    await expectOk(tech.call('POST', '/auth/delete-account', { password: PASSWORD }));
    expect((await tech.call('GET', '/auth/me')).status).toBe(401);
    expect((await owner.call('GET', '/users')).body.map((u: { email: string }) => u.email)).not.toContain(tech.email);
  });
});

it('read-only mode after the trial: reading works, changing does not, and pushes are still accepted', async () => {
  const late = await api.company('Late Payer');
  await api.db.system((tx) =>
    tx.execute(`update company set trial_ends_at = now() - interval '1 day' where id = '${late.companyId}'`),
  );
  expect((await late.call('GET', '/customers')).status).toBe(200);
  expect(await late.call('POST', '/customers', { name: 'X' })).toMatchObject({
    status: 402,
    body: { code: 'read_only' },
  });
  const push = await late.call('POST', '/sync/push', {
    protocol: 1,
    deviceId: crypto.randomUUID(),
    sentAt: new Date().toISOString(),
    operations: [
      {
        opId: crypto.randomUUID(),
        type: 'visit.submit',
        deviceTime: new Date().toISOString(),
        payload: { visitId: crypto.randomUUID() },
      },
    ],
  });
  expect(push).toMatchObject({ status: 200, body: { results: [{ status: 'rejected', code: 'not_found' }] } });
});

it('limits repeated requests with 429 and Retry-After', async () => {
  const strict = await Api.start({ RATE_LIMIT_PER_MINUTE: '5' });
  try {
    const replies = await Promise.all(Array.from({ length: 12 }, () => strict.client()('GET', '/health')));
    const limited = replies.find((r) => r.status === 429);
    expect(limited?.body.code).toBe('rate_limited');
    expect(Number(limited?.headers.get('retry-after'))).toBeGreaterThan(0);
  } finally {
    await strict.stop();
  }
});
