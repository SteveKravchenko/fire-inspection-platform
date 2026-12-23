import { randomUUID } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import type { OperationInput, OperationType, PullResponse } from '@fip/core';
import { generate } from 'otplib';
import { API, WEB } from '../playwright.config';

export const PASSWORD = 'correct horse battery';
const MAILPIT = process.env.MAILPIT_URL ?? 'http://127.0.0.1:8025';
export const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
export const address = (who: string) => `${who}-${randomUUID().slice(0, 8)}@example.com`;

interface Message {
  Subject: string;
  Text: string;
  Attachments: { FileName: string; ContentType: string; Size: number }[];
}
/** Waits for an email that really went through SMTP. */
export async function mail(to: string, subject: RegExp): Promise<Message> {
  let found: Message | undefined;
  await expect(async () => {
    const list = await (await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`)).json();
    const hit = list.messages.find((m: { Subject: string }) => subject.test(m.Subject));
    expect(hit, `an email to ${to} about ${subject}`).toBeTruthy();
    found = await (await fetch(`${MAILPIT}/api/v1/message/${hit.ID}`)).json();
  }).toPass({ timeout: 20_000 });
  return found!;
}
/** The address behind the button of an email. */
export async function link(to: string, subject: RegExp): Promise<string> {
  const url = (await mail(to, subject)).Text.split(/\s+/).find((word) => word.startsWith(`${WEB}/`));
  if (!url) throw new Error(`No link in the email to ${to}`);
  return url;
}

/** The code of the next half minute. The server accepts it, and the current one may have been used already. */
const nextCode = (secret: string) => generate({ secret, epoch: Math.floor(Date.now() / 1000) + 30 });
/** Sign-in data of the demo company that the seed creates. */
export const DEMO = {
  password: 'demo-password-123',
  secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
  office: 'office@demo.example',
  marcus: 'tech@demo.example',
  ana: 'tech2@demo.example',
  contact: 'manager@demo.example',
};
export async function signIn(page: Page, email: string, secret: string, password = PASSWORD) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByLabel('6-digit code').fill(await nextCode(secret));
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(/\/app/);
}

/** A technician's phone, reduced to the calls it makes. */
export class Phone {
  readonly deviceId = randomUUID();
  private constructor(private readonly token: string) {}
  static async signIn(email: string, password = PASSWORD, secret?: string) {
    const post = async (path: string, body: unknown) =>
      (
        await fetch(`${API}/api/v1/auth/${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-client': 'mobile' },
          body: JSON.stringify(body),
        })
      ).json();
    let answer = await post('login', { email, password });
    if (secret) {
      expect(answer.status, JSON.stringify(answer)).toBe('totp_required');
      const { challengeToken } = answer;
      // Each code works once. A second test process may need the next one.
      for (const offset of [-30, 0, 30]) {
        const code = await generate({ secret, epoch: Math.floor(Date.now() / 1000) + offset });
        answer = await post('2fa/verify', { challengeToken, code });
        if (answer.accessToken) break;
      }
    }
    expect(answer.accessToken, JSON.stringify(answer)).toBeTruthy();
    return new Phone(answer.accessToken);
  }
  async call<T = any>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${API}/api/v1${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-client': 'mobile', authorization: `Bearer ${this.token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    return (res.status === 204 ? undefined : await res.json()) as T;
  }
  pull = () => this.call<PullResponse>('GET', `/sync/pull?deviceId=${this.deviceId}`);
  op = <T extends OperationType>(type: T, payload: OperationInput<T>) => ({
    opId: randomUUID(),
    type,
    deviceTime: new Date().toISOString(),
    payload,
  });
  async push(...operations: { opId: string }[]) {
    const { results } = await this.call('POST', '/sync/push', {
      protocol: 1,
      deviceId: this.deviceId,
      sentAt: new Date().toISOString(),
      operations,
    });
    for (const result of results) expect(result.status, JSON.stringify(result)).toBe('applied');
  }
  async upload(fileId: string, kind: 'photo' | 'signature') {
    const target = await this.call('POST', '/files/presign', {
      fileId,
      kind,
      contentType: 'image/png',
      sizeBytes: PIXEL.length,
    });
    const put = await fetch(target.url, { method: 'PUT', headers: target.headers, body: new Uint8Array(PIXEL) });
    expect(put.ok).toBe(true);
    await this.call('POST', `/files/${fileId}/complete`);
  }
}
