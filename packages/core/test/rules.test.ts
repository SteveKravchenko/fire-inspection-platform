import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  addDays,
  addMonths,
  computeDue,
  countsAsDone,
  daysBetween,
  DEFAULT_RULE_SET,
  dueStatus,
  EXTINGUISHER_TYPES,
  localDate,
  maxDate,
  RECORDABLE_SERVICES,
  rulesSchema,
  SERVICES,
  worstStatus,
  type ExtinguisherType,
  type LastDone,
  type Service,
  type UnitDates,
} from '../src';

const rules = DEFAULT_RULE_SET.rules;
const unit = (
  type: ExtinguisherType,
  manufacturedOn: string | null = '2020-03-01',
  inServiceOn: string | null = '2020-04-01',
): UnitDates => ({
  type,
  manufacturedOn,
  inServiceOn,
});
const due = (u: UnitDates, service: Service, done: LastDone = {}) =>
  computeDue(u, rules, done).find((d) => d.service === service);

describe('NFPA 10 default rule set', () => {
  it('is a valid rule set that covers every extinguisher type', () => {
    expect(rulesSchema.parse(rules)).toEqual(rules);
    for (const type of EXTINGUISHER_TYPES) expect(rules[type]?.length).toBeGreaterThan(0);
  });

  it('spec example: a stored-pressure dry chemical unit made in March 2020 is due for six-year maintenance in March 2026', () => {
    expect(due(unit('dry_chemical'), 'six_year')?.dueOn).toBe('2026-03-01');
  });

  it('monthly: due when placed in service, then every 30 days, and met by annual maintenance', () => {
    expect(due(unit('co2'), 'monthly')?.dueOn).toBe('2020-04-01');
    expect(due(unit('co2'), 'monthly', { monthly: '2026-01-10' })?.dueOn).toBe('2026-02-09');
    expect(due(unit('co2'), 'monthly', { monthly: '2026-01-10', annual: '2026-01-20' })?.dueOn).toBe('2026-02-19');
  });

  it('annual: 12 months after the last one, and met by a hydrostatic test', () => {
    expect(due(unit('water'), 'annual')?.dueOn).toBe('2021-04-01');
    expect(due(unit('water'), 'annual', { annual: '2025-05-05', hydrostatic: '2025-11-11' })?.dueOn).toBe('2026-11-11');
  });

  it.each([
    ['water', 5],
    ['wet_chemical', 5],
    ['foam', 5],
    ['co2', 5],
    ['dry_chemical_stainless', 5],
    ['dry_chemical', 12],
    ['clean_agent', 12],
  ] as const)('hydrostatic: %s every %i years', (type, years) => {
    expect(due(unit(type), 'hydrostatic')?.dueOn).toBe(`${2020 + years}-03-01`);
    expect(due(unit(type), 'hydrostatic', { hydrostatic: '2025-06-30' })?.dueOn).toBe(`${2025 + years}-06-30`);
  });

  it('six-year applies only to 12-year stored-pressure types and restarts at a hydrostatic test', () => {
    const withSixYear = EXTINGUISHER_TYPES.filter((type) => due(unit(type), 'six_year'));
    expect(withSixYear).toEqual(['dry_chemical', 'clean_agent']);
    expect(due(unit('dry_chemical'), 'six_year', { six_year: '2026-03-10', hydrostatic: '2032-03-01' })?.dueOn).toBe(
      '2038-03-01',
    );
  });

  it('internal examination applies to cartridge-operated units every year', () => {
    expect(due(unit('dry_chemical_cartridge'), 'internal_exam', { internal_exam: '2026-02-02' })?.dueOn).toBe(
      '2027-02-02',
    );
  });

  it('nonrechargeable units are replaced 12 years after manufacture, whatever was inspected', () => {
    expect(due(unit('nonrechargeable'), 'replace', { annual: '2031-12-01' })?.dueOn).toBe('2032-03-01');
    expect(due(unit('nonrechargeable'), 'hydrostatic')).toBeUndefined();
  });

  it('unknown dates need attention instead of looking current', () => {
    const unknown = unit('dry_chemical', null, null);
    const dues = computeDue(unknown, rules, { monthly: '2026-01-01', annual: '2026-01-01' });
    expect(dues.find((d) => d.service === 'six_year')?.dueOn).toBeNull();
    expect(worstStatus(dues, '2026-01-02')).toBe('needs_info');
    expect(worstStatus([], '2026-01-02')).toBe('needs_info');
  });
});

describe('due status', () => {
  const item = { dueOn: '2026-03-01', dueSoonDays: 30 };
  it.each([
    ['2026-01-01', 'current'],
    ['2026-01-29', 'current'],
    ['2026-01-30', 'due'],
    ['2026-03-01', 'due'],
    ['2026-03-02', 'overdue'],
  ] as const)('on %s it is %s', (today, status) => expect(dueStatus(item, today)).toBe(status));

  it('the most urgent service decides for the unit', () => {
    const far = { dueOn: '2030-01-01', dueSoonDays: 30 };
    expect(worstStatus([far, item], '2026-01-01')).toBe('current');
    expect(worstStatus([far, item], '2026-03-01')).toBe('due');
    expect(worstStatus([far, item], '2026-04-01')).toBe('overdue');
  });
});

describe('dates', () => {
  it('clamps month ends and handles leap years', () => {
    expect(addMonths('2024-01-31', 1)).toBe('2024-02-29');
    expect(addMonths('2024-02-29', 12)).toBe('2025-02-28');
    expect(addMonths('2025-11-30', 3)).toBe('2026-02-28');
    expect(addDays('2024-02-28', 2)).toBe('2024-03-01');
  });
  it('uses the company time zone for the calendar date', () => {
    expect(localDate('2026-03-02T03:30:00Z', 'America/Denver')).toBe('2026-03-01');
    expect(localDate('2026-03-02T03:30:00Z', 'UTC')).toBe('2026-03-02');
  });
  it('rejects something that is not a date', () => expect(() => addDays('03/01/2026', 1)).toThrow(RangeError));
});

describe('rule engine properties', () => {
  const date = fc.integer({ min: 0, max: 18_000 }).map((n) => addDays('2000-01-01', n));
  const lastDone = fc.dictionary(fc.constantFrom(...SERVICES), date) as fc.Arbitrary<LastDone>;
  const anyUnit = fc.record({ type: fc.constantFrom(...EXTINGUISHER_TYPES), manufacturedOn: date, inServiceOn: date });

  it('recording a service never brings a due date forward', () => {
    fc.assert(
      fc.property(anyUnit, lastDone, fc.constantFrom(...SERVICES), date, (u, done, service, recorded) => {
        const before = computeDue(u, rules, done);
        const after = computeDue(u, rules, { ...done, [service]: maxDate(done[service], recorded) });
        before.forEach((b, i) => {
          if (b.lastDoneOn) expect(after[i]!.dueOn! >= b.dueOn!).toBe(true);
        });
      }),
    );
  });

  it('every due date is after the date the service was last met', () => {
    fc.assert(
      fc.property(anyUnit, lastDone, (u, done) => {
        for (const d of computeDue(u, rules, done)) {
          if (d.lastDoneOn) expect(daysBetween(d.lastDoneOn, d.dueOn!)).toBeGreaterThan(0);
          expect(d.dueOn).not.toBeNull();
        }
      }),
    );
  });

  it('failed work counts only for the frequent services', () => {
    expect(RECORDABLE_SERVICES.filter((service) => countsAsDone(service, false))).toEqual(['monthly', 'annual']);
    expect(countsAsDone('hydrostatic', true)).toBe(true);
  });

  it('edited rules with a circular "satisfied by" still finish', () => {
    const circular = rulesSchema.parse({
      co2: rules.co2!.map((r) => ({ ...r, satisfiedBy: ['monthly', 'annual', 'hydrostatic'] })),
    });
    expect(
      computeDue(unit('co2'), circular, { monthly: '2026-01-01' }).every((d) => d.lastDoneOn === '2026-01-01'),
    ).toBe(true);
  });
});
