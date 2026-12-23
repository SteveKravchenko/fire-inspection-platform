import type { Role } from './enums';

export const PLANS = ['solo', 'team', 'pro'] as const;
export type Plan = (typeof PLANS)[number];

export interface PlanLimits {
  name: string;
  monthlyCents: number;
  yearlyCents: number;
  technicians: number;
  officeUsers: number;
  calendarAndAgreements: boolean;
  portalQuoteApproval: boolean;
  portalMultiSite: boolean;
  customBranding: boolean;
}

/** Yearly billing gets two months free. */
export const PLAN_LIMITS: Record<Plan, PlanLimits> = {
  solo: {
    name: 'Solo',
    monthlyCents: 3900,
    yearlyCents: 39000,
    technicians: 1,
    officeUsers: 1,
    calendarAndAgreements: false,
    portalQuoteApproval: false,
    portalMultiSite: false,
    customBranding: false,
  },
  team: {
    name: 'Team',
    monthlyCents: 9900,
    yearlyCents: 99000,
    technicians: 5,
    officeUsers: 2,
    calendarAndAgreements: true,
    portalQuoteApproval: true,
    portalMultiSite: false,
    customBranding: true,
  },
  pro: {
    name: 'Pro',
    monthlyCents: 19900,
    yearlyCents: 199000,
    technicians: 15,
    officeUsers: 5,
    calendarAndAgreements: true,
    portalQuoteApproval: true,
    portalMultiSite: true,
    customBranding: true,
  },
};

export const TRIAL_DAYS = 14;
export const GRACE_DAYS = 14;
export const SUBSCRIPTION_STATUSES = ['trialing', 'active', 'past_due', 'canceled'] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export interface SubscriptionState {
  status: SubscriptionStatus;
  trialEndsAt: Date | string;
  pastDueSince: Date | string | null;
}

/**
 * Whether the company can still change data. Read-only mode never hides or deletes records, and the phone can always
 * push finished work: a late payment must not cost anyone an inspection.
 */
export function accessMode(sub: SubscriptionState, now: Date): 'full' | 'read_only' {
  if (sub.status === 'active') return 'full';
  if (sub.status === 'trialing') return now < new Date(sub.trialEndsAt) ? 'full' : 'read_only';
  if (sub.status === 'past_due' && sub.pastDueSince)
    return now.getTime() < new Date(sub.pastDueSince).getTime() + GRACE_DAYS * 86_400_000 ? 'full' : 'read_only';
  return 'read_only';
}

/** Owners count as office users, so a one-person Solo shop is one owner plus one technician login. */
export function seatAvailable(plan: Plan, role: Role, active: Role[]): boolean {
  const limits = PLAN_LIMITS[plan];
  const technicians = active.filter((r) => r === 'technician').length;
  return role === 'technician' ? technicians < limits.technicians : active.length - technicians < limits.officeUsers;
}
