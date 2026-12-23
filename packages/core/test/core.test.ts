import { describe, expect, it } from 'vitest';
import {
  accessMode,
  can,
  canManageRole,
  CHECKLISTS,
  checklistLabel,
  csvCell,
  deriveUnitStatus,
  formatMoney,
  groupBy,
  newUnit,
  parseOperation,
  type PERMISSIONS,
  quoteOutcome,
  quoteTotal,
  requiresTotp,
  rulesSchema,
  seatAvailable,
  signupInput,
  suggestPriceItem,
  tagCode,
  toCsv,
  type Role,
  type UnitEventKind,
} from '../src';

it('groups in the order things were found', () => {
  const groups = groupBy(['pear', 'apple', 'plum', 'avocado'], (word) => word[0]);
  expect([...groups]).toEqual([
    ['p', ['pear', 'plum']],
    ['a', ['apple', 'avocado']],
  ]);
});

describe('permissions', () => {
  const table: Record<string, Role[]> = {
    manage_billing: ['owner'],
    manage_team: ['owner', 'office'],
    manage_register: ['owner', 'office'],
    add_equipment: ['owner', 'office', 'technician'],
    schedule: ['owner', 'office'],
    inspect: ['owner', 'office', 'technician'],
    correct_inspection: ['owner', 'office'],
    send_quotes: ['owner', 'office'],
    view_audit: ['owner', 'office'],
  };
  it.each(Object.entries(table))('%s matches the requirements table', (permission, roles) => {
    for (const role of ['owner', 'office', 'technician'] as const)
      expect(can(role, permission as keyof typeof PERMISSIONS)).toBe(roles.includes(role));
  });
  it('office staff cannot touch an owner; only technicians may skip the second factor', () => {
    expect(canManageRole('office', 'owner')).toBe(false);
    expect(canManageRole('office', 'technician')).toBe(true);
    expect(canManageRole('technician', 'technician')).toBe(false);
    expect(canManageRole('owner', 'owner')).toBe(true);
    expect([requiresTotp('owner'), requiresTotp('office'), requiresTotp('technician')]).toEqual([true, true, false]);
  });
});

describe('plans', () => {
  const now = new Date('2026-06-15T00:00:00Z');
  it('trial, active, grace period and read-only', () => {
    const base = { trialEndsAt: '2026-06-10T00:00:00Z', pastDueSince: null };
    expect(accessMode({ ...base, status: 'trialing' }, now)).toBe('read_only');
    expect(accessMode({ ...base, status: 'trialing', trialEndsAt: '2026-06-20T00:00:00Z' }, now)).toBe('full');
    expect(accessMode({ ...base, status: 'active' }, now)).toBe('full');
    expect(accessMode({ ...base, status: 'past_due', pastDueSince: '2026-06-02T00:00:00Z' }, now)).toBe('full');
    expect(accessMode({ ...base, status: 'past_due', pastDueSince: '2026-05-31T00:00:00Z' }, now)).toBe('read_only');
    expect(accessMode({ ...base, status: 'canceled' }, now)).toBe('read_only');
  });
  it('counts technician and office seats apart', () => {
    expect(seatAvailable('solo', 'technician', ['owner'])).toBe(true);
    expect(seatAvailable('solo', 'technician', ['owner', 'technician'])).toBe(false);
    expect(seatAvailable('solo', 'office', ['owner'])).toBe(false);
    expect(seatAvailable('team', 'office', ['owner', 'technician'])).toBe(true);
  });
});

describe('unit status', () => {
  const at = (kind: UnitEventKind, day: number) => ({
    kind,
    occurredAt: `2026-01-${String(day).padStart(2, '0')}T10:00:00Z`,
  });
  it.each<[string, ReturnType<typeof at>[], string]>([
    ['no events', [], 'in_service'],
    ['missing', [at('installed', 1), at('marked_missing', 2)], 'missing'],
    ['inspected after missing', [at('marked_missing', 2), at('inspected', 3)], 'in_service'],
    ['missing arrives late', [at('inspected', 3), at('marked_missing', 2)], 'in_service'],
    ['taken out', [at('installed', 1), at('taken_out', 2), at('inspected', 3)], 'out_of_service'],
    ['back in service', [at('taken_out', 2), at('put_in_service', 3)], 'in_service'],
    ['removed is final', [at('removed', 2), at('put_in_service', 3)], 'removed'],
    ['found again', [at('marked_missing', 2), at('moved', 3), at('found', 4)], 'in_service'],
  ])('%s', (_name, events, status) => expect(deriveUnitStatus(events)).toBe(status));
});

describe('quotes', () => {
  it('totals in whole cents and works out the outcome', () => {
    expect(
      quoteTotal([
        { quantity: 3, unitPriceCents: 1999 },
        { quantity: 1, unitPriceCents: 5 },
      ]),
    ).toBe(6002);
    expect(formatMoney(6002)).toBe('$60.02');
    expect(quoteOutcome([{ approved: true }, { approved: true }])).toBe('approved');
    expect(quoteOutcome([{ approved: true }, { approved: false }])).toBe('partially_approved');
    expect(quoteOutcome([{ approved: false }])).toBe('declined');
  });
  it('suggests a price item for a deficiency', () => {
    const items = [
      { id: '1', name: 'Recharge, 5 lb ABC', kind: 'service' as const, unitPriceCents: 3500 },
      { id: '2', name: 'New 5 lb ABC extinguisher', kind: 'part' as const, unitPriceCents: 8900 },
      { id: '3', name: 'Labor, per hour', kind: 'labor' as const, unitPriceCents: 9500 },
    ];
    expect(suggestPriceItem('low_pressure', items)?.id).toBe('1');
    expect(suggestPriceItem('missing', items)?.id).toBe('2');
    expect(suggestPriceItem('other', items)).toBeNull();
  });
});

describe('csv', () => {
  it('quotes cells and defuses formulas', () => {
    expect(csvCell('=HYPERLINK("http://x")')).toBe(`"'=HYPERLINK(""http://x"")"`);
    expect(csvCell('+1')).toBe(`'+1`);
    expect(csvCell(-5)).toBe('-5');
    expect(csvCell(null)).toBe('');
    expect(toCsv(['a', 'b'], [['x, y', true]])).toBe('a,b\r\n"x, y",true\r\n');
  });
});

describe('schemas', () => {
  it('normalises input and rejects bad values', () => {
    const base = { companyName: ' Acme ', name: 'Jo', password: 'long enough password', acceptTerms: true };
    expect(signupInput.parse({ ...base, email: ' Jo@Example.COM ' })).toMatchObject({
      companyName: 'Acme',
      email: 'jo@example.com',
    });
    expect(signupInput.safeParse({ ...base, email: 'jo@example.com', timezone: 'Mars/Base' }).success).toBe(false);
    expect(newUnit.safeParse({ type: 'co2', manufacturedOn: '2026-02-30' }).success).toBe(false);
    expect(tagCode.safeParse('AB\u0000C').success).toBe(false);
    const monthly = { service: 'monthly', every: { count: 30, unit: 'day' }, basis: 'in_service', source: 'x' };
    expect(rulesSchema.safeParse({ co2: [monthly, monthly] }).success).toBe(false);
  });
  it('rejects one bad operation with a reason', () => {
    const envelope = { opId: crypto.randomUUID(), deviceTime: '2026-01-01T00:00:00Z' };
    expect(parseOperation({ ...envelope, type: 'nope', payload: {} })).toEqual({
      ok: false,
      reason: 'Unknown operation nope',
    });
    expect(parseOperation({ ...envelope, type: 'visit.submit', payload: {} })).toMatchObject({ ok: false });
    expect(
      parseOperation({ ...envelope, type: 'visit.submit', payload: { visitId: crypto.randomUUID() } }),
    ).toMatchObject({ ok: true });
  });
  it('labels every checklist item', () => {
    for (const items of Object.values(CHECKLISTS)) expect(new Set(items.map((i) => i.key)).size).toBe(items.length);
    expect(checklistLabel('monthly', 'gauge')).toBe('Gauge in the operable range');
    expect(checklistLabel('monthly', 'custom')).toBe('custom');
  });
});
