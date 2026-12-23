import type {
  DeficiencyStatus,
  DeficiencyType,
  DueStatus,
  ExtinguisherType,
  Frequency,
  LastDone,
  Permission,
  Plan,
  PlanLimits,
  PriceKind,
  QuoteStatus,
  RecordableService,
  Role,
  Rules,
  Service,
  Severity,
  SubscriptionStatus,
  UnitEventKind,
  UnitStatus,
  VisitStatus,
} from '@fip/core';

/* What the API answers. The inputs it accepts are the schemas in @fip/core. */
export interface Me {
  id: string;
  name: string;
  role: Role;
  permissions: Permission[];
  company: { id: string; name: string; timezone: string };
  plan: PlanLimits & { key: Plan; status: SubscriptionStatus; trialEndsAt: string };
  readOnly: boolean;
}
export type Counts = Partial<Record<DueStatus | UnitStatus, number>>;
export interface Dashboard {
  today: string;
  inService: number;
  overdue: number;
  due: number;
  needsInfo: number;
  missing: number;
  openDeficiencies: number;
  quotesWaiting: number;
  quotesWaitingCents: number;
  workToSchedule: number;
  visitsToday: number;
  toReview: number;
  serviceRequests: number;
  visits: { id: string; siteName: string; status: VisitStatus; technicianName: string | null }[];
  hasCustomers: boolean;
}
export interface CustomerRow {
  id: string;
  name: string;
  billingName: string;
  billingEmail: string;
  sites: number;
  units: number;
}
export interface Customer {
  id: string;
  name: string;
  billingName: string;
  billingEmail: string;
  billingAddress: string;
  paymentTermsDays: number;
  ruleSetId: string | null;
}
export interface SiteRow {
  id: string;
  name: string;
  address: string;
  customerId: string;
  customerName: string;
  counts: Counts;
}
export interface Contact {
  id: string;
  name: string;
  email: string;
  phone: string;
  receivesReports: boolean;
  portalAccess: boolean;
}
export interface Site extends SiteRow {
  lat: number | null;
  lng: number | null;
  accessNotes: string;
  hours: string;
  ruleSetId: string | null;
  contacts: Contact[];
}
export interface Place {
  building: string;
  floor: string;
  room: string;
  spot: string;
}
export interface UnitRow extends Place {
  id: string;
  siteId: string;
  siteName: string;
  tagCode: string | null;
  type: ExtinguisherType;
  rating: string;
  size: string;
  manufacturer: string;
  serial: string;
  manufacturedOn: string | null;
  status: UnitStatus;
  due: DueStatus;
  nextDueOn: string | null;
  openDeficiencies: number;
}
export interface Unit extends Omit<UnitRow, 'nextDueOn' | 'openDeficiencies'> {
  customerName: string;
  inServiceOn: string | null;
  lastDone: LastDone;
  today: string;
  services: { service: Service; lastDoneOn: string | null; dueOn: string | null; dueSoonDays: number }[];
  photos: string[];
}
export interface ChecklistAnswer {
  key: string;
  passed: boolean;
  note: string;
}
export interface Inspection {
  id: string;
  unitId: string;
  visitId: string | null;
  service: RecordableService;
  passed: boolean;
  items: ChecklistAnswer[];
  note: string;
  performedAt: string;
  receivedAt: string;
  technicianName: string;
  licenseNumber: string;
  correctsId: string | null;
  correctionReason: string | null;
}
export interface History {
  events: { id: string; kind: UnitEventKind; occurredAt: string; actorName: string; summary: string }[];
  inspections: Inspection[];
  deficiencies: {
    id: string;
    type: DeficiencyType;
    severity: Severity;
    status: DeficiencyStatus;
    note: string;
    recordedAt: string;
    recordedBy: string;
    fixedAt: string | null;
    photos: (string | null)[];
  }[];
  tags: { code: string; assignedAt: string; retiredAt: string | null }[];
  edits: {
    id: string;
    field: string;
    oldValue: string | null;
    newValue: string | null;
    changedAt: string;
    changedBy: string;
    applied: boolean;
  }[];
}
export interface DueSite {
  siteId: string;
  siteName: string;
  address: string;
  customerName: string;
  units: number;
  overdue: number;
  needsInfo: number;
  earliest: string | null;
  services: Partial<Record<Service, number>>;
  nextVisitOn: string | null;
}
export interface CalendarVisit {
  id: string;
  siteId: string;
  siteName: string;
  address: string;
  technicianId: string | null;
  technicianName: string | null;
  scheduledOn: string;
  status: VisitStatus;
  routeOrder: number;
  fromAgreement: boolean;
}
export interface VisitRow {
  id: string;
  siteId: string;
  siteName: string;
  customerName: string;
  technicianName: string | null;
  scheduledOn: string;
  submittedAt: string | null;
  status: VisitStatus;
  inspections: number;
  failed: number;
  deficiencies: number;
  reportSentAt: string | null;
}
export interface Visit {
  id: string;
  siteId: string;
  siteName: string;
  address: string;
  customerName: string;
  technicianId: string | null;
  technicianName: string | null;
  scheduledOn: string;
  status: VisitStatus;
  notes: string;
  checkedInAt: string | null;
  checkedOutAt: string | null;
  submittedAt: string | null;
  inspections: (Inspection & Place & { tagCode: string | null; type: ExtinguisherType })[];
  deficiencies: {
    id: string;
    unitId: string;
    type: DeficiencyType;
    severity: Severity;
    status: DeficiencyStatus;
    note: string;
    tagCode: string | null;
    photos: (string | null)[];
  }[];
  signatures: { role: 'customer' | 'technician'; signerName: string; signedAt: string; image: string | null }[];
  reports: { id: string; version: number; sentTo: string[]; sentAt: string | null; createdAt: string }[];
  flags: { id: string; detail: string }[];
  contacts: { name: string; email: string; receivesReports: boolean }[];
}
export interface Agreement {
  id: string;
  siteId: string;
  siteName: string;
  customerName: string;
  technicianId: string | null;
  technicianName: string | null;
  frequency: Frequency;
  nextVisitOn: string;
  notes: string;
  active: boolean;
}
export interface DeficiencyRow extends Place {
  id: string;
  unitId: string;
  type: DeficiencyType;
  severity: Severity;
  note: string;
  status: DeficiencyStatus;
  recordedAt: string;
  recordedBy: string;
  tagCode: string | null;
  siteId: string;
  siteName: string;
  customerName: string;
  photos: (string | null)[];
}
export interface QuoteRow {
  id: string;
  number: number;
  status: QuoteStatus;
  totalCents: number;
  sentAt: string | null;
  expiresOn: string | null;
  decidedBy: string | null;
  siteName: string;
  customerName: string;
}
export interface QuoteLine {
  id: string;
  deficiencyId: string | null;
  priceItemId: string | null;
  description: string;
  quantity: number;
  unitPriceCents: number;
  approved: boolean | null;
  problem: string;
}
export interface Quote {
  id: string;
  siteId: string;
  siteName: string;
  number: number;
  status: QuoteStatus;
  currency: string;
  totalCents: number;
  note: string;
  validDays: number;
  sentTo: string[];
  sentAt: string | null;
  expiresOn: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionIp: string | null;
  declineReason: string | null;
  contacts: { name: string; email: string }[];
  lines: QuoteLine[];
}
export interface QuoteSuggestion {
  siteName: string;
  customerName: string;
  contacts: { name: string; email: string }[];
  deficiencies: {
    id: string;
    type: DeficiencyType;
    note: string;
    severity: Severity;
    tagCode: string | null;
    suggestedItemId: string | null;
  }[];
}
export interface PriceItem {
  id: string;
  name: string;
  kind: PriceKind;
  unitPriceCents: number;
  active: boolean;
}
export interface RuleSet {
  id: string;
  name: string;
  source: string;
  codeEdition: string;
  version: number;
  rules: Rules;
}
export interface User {
  id: string;
  name: string;
  email: string;
  role: Role;
  active: boolean;
  licenseNumber: string;
  licenseExpiresOn: string | null;
  pending: boolean;
  lastSeenAt: string | null;
}
export interface Company {
  id: string;
  name: string;
  address: string;
  phone: string;
  email: string;
  licenseNumbers: string;
  timezone: string;
  brandColor: string;
  defaultRuleSetId: string | null;
  visitReminders: boolean;
  plan: Plan;
  subscriptionStatus: SubscriptionStatus;
  trialEndsAt: string;
  currentPeriodEnd: string | null;
  hasSubscription: boolean;
  logoUrl: string | null;
}
export interface Review {
  flags: {
    id: string;
    kind: string;
    detail: string;
    unitId: string | null;
    visitId: string | null;
    createdAt: string;
  }[];
  requests: { id: string; siteId: string; siteName: string; message: string; createdAt: string }[];
  work: { id: string; siteId: string; siteName: string; description: string; quantity: number; quoteNumber: number }[];
}
export interface PortalQuote {
  id: string;
  number: number;
  status: QuoteStatus;
  open: boolean;
  siteName: string;
  address: string;
  company: { name: string; phone: string; email: string; brandColor: string };
  currency: string;
  totalCents: number;
  note: string;
  expiresOn: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  lines: (Omit<QuoteLine, 'deficiencyId' | 'priceItemId'> & { photos: string[] })[];
}
