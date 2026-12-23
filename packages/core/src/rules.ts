import { z } from 'zod';
import { EXTINGUISHER_TYPES, SERVICES, type ExtinguisherType, type RecordableService, type Service } from './enums';
import { addDays, addMonths, daysBetween, maxDate, type IsoDate } from './dates';

/**
 * Inspection rule engine. Every interval is data: a company copies the default set and edits it to what its
 * authority having jurisdiction (AHJ) enforces. The server and the phone run this same code.
 */
export const ruleSchema = z.object({
  service: z.enum(SERVICES),
  every: z.object({ count: z.number().int().min(1).max(1200), unit: z.enum(['day', 'month']) }),
  /** Where the first interval is counted from when the service has never been recorded. */
  basis: z.enum(['in_service', 'manufactured']),
  /** Due as soon as the unit is placed in service, instead of one interval later. */
  dueAtStart: z.boolean().default(false),
  /** Other services that include this one and so restart its clock. */
  satisfiedBy: z.array(z.enum(SERVICES)).default([]),
  /** How many days ahead the unit shows as "due". */
  dueSoonDays: z.number().int().min(0).max(365).default(30),
  source: z.string().trim().min(1).max(200),
});
export type Rule = z.infer<typeof ruleSchema>;

export const rulesSchema = z
  .partialRecord(z.enum(EXTINGUISHER_TYPES), z.array(ruleSchema).max(12))
  .superRefine((rules, ctx) => {
    for (const [type, list] of Object.entries(rules)) {
      const seen = new Set<string>();
      for (const rule of list ?? []) {
        if (seen.has(rule.service))
          ctx.addIssue({ code: 'custom', path: [type], message: `${rule.service} is listed twice` });
        seen.add(rule.service);
      }
    }
  });
export type Rules = z.infer<typeof rulesSchema>;

const NFPA = 'NFPA 10 (2022)';
const monthly: Rule = {
  service: 'monthly',
  every: { count: 30, unit: 'day' },
  basis: 'in_service',
  dueAtStart: true,
  satisfiedBy: ['annual'],
  dueSoonDays: 7,
  source: `${NFPA}, 7.2.1`,
};
const annual: Rule = {
  service: 'annual',
  every: { count: 12, unit: 'month' },
  basis: 'in_service',
  dueAtStart: false,
  satisfiedBy: ['hydrostatic'],
  dueSoonDays: 30,
  source: `${NFPA}, 7.3`,
};
const internalExam: Rule = {
  service: 'internal_exam',
  every: { count: 12, unit: 'month' },
  basis: 'in_service',
  dueAtStart: false,
  satisfiedBy: ['hydrostatic'],
  dueSoonDays: 30,
  source: `${NFPA}, 7.3, cartridge operated`,
};
const sixYear: Rule = {
  service: 'six_year',
  every: { count: 72, unit: 'month' },
  basis: 'manufactured',
  dueAtStart: false,
  satisfiedBy: ['hydrostatic'],
  dueSoonDays: 30,
  source: `${NFPA}, 7.3, six-year internal examination`,
};
const hydro = (years: number): Rule => ({
  service: 'hydrostatic',
  every: { count: years * 12, unit: 'month' },
  basis: 'manufactured',
  dueAtStart: false,
  satisfiedBy: [],
  dueSoonDays: 30,
  source: `${NFPA}, chapter 8, ${years}-year types`,
});
const replaceAfter12: Rule = {
  service: 'replace',
  every: { count: 144, unit: 'month' },
  basis: 'manufactured',
  dueAtStart: false,
  satisfiedBy: [],
  dueSoonDays: 60,
  source: `${NFPA}, nonrechargeable, 12 years from manufacture`,
};

export const DEFAULT_RULE_SET = {
  name: 'NFPA 10 default',
  source: 'NFPA 10, Standard for Portable Fire Extinguishers',
  codeEdition: '2022',
  rules: {
    dry_chemical: [monthly, annual, sixYear, hydro(12)],
    dry_chemical_stainless: [monthly, annual, hydro(5)],
    dry_chemical_cartridge: [monthly, annual, internalExam, hydro(12)],
    clean_agent: [monthly, annual, sixYear, hydro(12)],
    co2: [monthly, annual, hydro(5)],
    water: [monthly, annual, hydro(5)],
    foam: [monthly, annual, hydro(5)],
    wet_chemical: [monthly, annual, hydro(5)],
    nonrechargeable: [monthly, annual, replaceAfter12],
  } satisfies Rules as Rules,
};

/** Work that must succeed before it restarts a multi-year interval. A failed monthly or annual was still performed. */
export const MUST_PASS_SERVICES: RecordableService[] = ['six_year', 'hydrostatic', 'internal_exam'];
export const countsAsDone = (service: RecordableService, passed: boolean): boolean =>
  passed || !MUST_PASS_SERVICES.includes(service);

export type LastDone = Partial<Record<Service, IsoDate | null>>;
export interface UnitDates {
  type: ExtinguisherType;
  manufacturedOn: IsoDate | null;
  inServiceOn: IsoDate | null;
}
export interface ServiceDue {
  service: Service;
  lastDoneOn: IsoDate | null;
  /** null when a date the rule needs is unknown. Such units are listed for attention, never shown as current. */
  dueOn: IsoDate | null;
  dueSoonDays: number;
}

/** The last time a service was met, by itself or by a service that includes it (followed through the chain). */
export function lastMet(service: Service, rules: Rule[], done: LastDone, visited = new Set<Service>()): IsoDate | null {
  if (visited.has(service)) return null;
  visited.add(service);
  const rule = rules.find((r) => r.service === service);
  return maxDate(done[service], ...(rule?.satisfiedBy ?? []).map((other) => lastMet(other, rules, done, visited)));
}

export function computeDue(unit: UnitDates, rules: Rules, done: LastDone): ServiceDue[] {
  const list = rules[unit.type] ?? [];
  return list.map((rule) => {
    const lastDoneOn = lastMet(rule.service, list, done);
    const base = lastDoneOn ?? (rule.basis === 'manufactured' ? unit.manufacturedOn : unit.inServiceOn);
    let dueOn: IsoDate | null = null;
    if (base) {
      if (!lastDoneOn && rule.dueAtStart) dueOn = base;
      else dueOn = rule.every.unit === 'day' ? addDays(base, rule.every.count) : addMonths(base, rule.every.count);
    }
    return { service: rule.service, lastDoneOn, dueOn, dueSoonDays: rule.dueSoonDays };
  });
}

export const DUE_STATUSES = ['overdue', 'needs_info', 'due', 'current'] as const;
export type DueStatus = (typeof DUE_STATUSES)[number];
export const DUE_STATUS_LABELS: Record<DueStatus, string> = {
  overdue: 'Overdue',
  needs_info: 'Needs dates',
  due: 'Due',
  current: 'Current',
};

export function dueStatus(due: Pick<ServiceDue, 'dueOn' | 'dueSoonDays'>, today: IsoDate): DueStatus {
  if (!due.dueOn) return 'needs_info';
  const days = daysBetween(today, due.dueOn);
  if (days < 0) return 'overdue';
  return days <= due.dueSoonDays ? 'due' : 'current';
}

/** The most urgent status over all of a unit's services. A unit with no rules needs attention, not a green tick. */
export function worstStatus(dues: Pick<ServiceDue, 'dueOn' | 'dueSoonDays'>[], today: IsoDate): DueStatus {
  if (dues.length === 0) return 'needs_info';
  const found = new Set(dues.map((due) => dueStatus(due, today)));
  return DUE_STATUSES.find((status) => found.has(status)) ?? 'current';
}
