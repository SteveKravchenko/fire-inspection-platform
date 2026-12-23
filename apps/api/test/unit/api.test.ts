import { describe, expect, it } from 'vitest';
import { mapStatus } from '../../src/billing/billing.service';
import { decrypt, encrypt } from '../../src/common/crypto';
import { loadConfig } from '../../src/config';
import { readDate, readType } from '../../src/register/import';
import { html, join } from '../../src/reports/html';
import { suggestRoute } from '../../src/schedule/route';

describe('import parsing', () => {
  it.each([
    ['2020-03-15', '2020-03-15'],
    ['3/5/2020', '2020-03-05'],
    ['03/2020', '2020-03-01'],
    ['2020-3', '2020-03-01'],
    ['2020', '2020-01-01'],
    ['2/30/2020', null],
    ['yesterday', null],
  ])('reads the date %s', (text, expected) => expect(readDate(text)).toBe(expected));
  it.each([
    ['ABC', 'dry_chemical'],
    ['10lb Stainless Dry Chem', 'dry_chemical_stainless'],
    ['Cartridge operated', 'dry_chemical_cartridge'],
    ['CO2', 'co2'],
    ['Class K', 'wet_chemical'],
    ['Halotron', 'clean_agent'],
    ['disposable ABC', 'nonrechargeable'],
    ['laser', null],
  ])('reads the type %s', (text, expected) => expect(readType(text)).toBe(expected));
});

it('escapes text in documents and leaves nested templates alone', () => {
  expect(html`<p>${'<script>"x"</script>'}</p>${join([html`<b>${'&'}</b>`])}${null}`.text).toBe(
    '<p>&lt;script&gt;&quot;x&quot;&lt;/script&gt;</p><b>&amp;</b>',
  );
});

it('encrypts with a new nonce each time and notices changes', () => {
  const key = 'k'.repeat(40);
  const sealed = encrypt(key, 'secret');
  expect(encrypt(key, 'secret')).not.toBe(sealed);
  expect(decrypt(key, sealed)).toBe('secret');
  expect(() => decrypt('other key '.repeat(4), sealed)).toThrow();
});

it('orders a route by distance and keeps sites without a location last', () => {
  const at = (name: string, lat: number | null, lng: number | null) => ({ id: name, lat, lng });
  const names = suggestRoute([
    at('a', 0, 0),
    at('far', 0, 9),
    at('near', 0, 1),
    at('nowhere', null, null),
    at('middle', 0, 4),
  ]).map((s) => s.id);
  expect(names.at(-1)).toBe('nowhere');
  expect(['a near middle far', 'far middle near a']).toContain(names.slice(0, 4).join(' '));
});

it('maps Stripe states', () => {
  expect(['active', 'trialing', 'past_due', 'unpaid', 'canceled'].map(mapStatus)).toEqual([
    'active',
    'active',
    'past_due',
    'past_due',
    'canceled',
  ]);
});

describe('configuration', () => {
  const production = {
    NODE_ENV: 'production',
    JWT_SECRET: 'x'.repeat(40),
    ENCRYPTION_KEY: 'y'.repeat(40),
    WEB_URL: 'https://app.example.com',
  };
  it('accepts a complete production set-up', () => expect(loadConfig(production).NODE_ENV).toBe('production'));
  it('refuses development secrets, plain http and a missing bucket in production', () => {
    expect(() => loadConfig({ ...production, JWT_SECRET: undefined })).toThrow(/JWT_SECRET/);
    expect(() => loadConfig({ ...production, WEB_URL: 'http://app.example.com' })).toThrow(/https/);
    expect(() => loadConfig({ ...production, STORAGE: 's3' })).toThrow(/S3_BUCKET/);
  });
});
