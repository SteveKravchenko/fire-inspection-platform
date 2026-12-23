import { z } from 'zod';
import {
  DEFICIENCY_TYPES,
  RECORDABLE_SERVICES,
  SEVERITIES,
  type DeficiencyStatus,
  type DeficiencyType,
  type PriceKind,
  type RecordableService,
  type Service,
  type Severity,
  type VisitStatus,
} from './enums';
import { checklistResult, newUnit, tagCode, unitFields, uuid, type UnitFields } from './schemas';
import type { Rules } from './rules';
import type { UnitStatus } from './unit-status';

/** Phones and server agree on this number. The server supports the current and the previous version. */
export const SYNC_PROTOCOL = 1;
/** The phone's clock may differ from the server's by this much before its records are flagged for review. */
export const CLOCK_SKEW_MINUTES = 10;
export const MAX_PUSH_OPERATIONS = 200;

const note = z.string().trim().max(2000).default('');
const photoIds = z.array(uuid).max(10).default([]);

const payloads = {
  'visit.check_in': z.object({
    visitId: uuid,
    lat: z.number().min(-90).max(90).nullable(),
    lng: z.number().min(-180).max(180).nullable(),
  }),
  'visit.check_out': z.object({ visitId: uuid }),
  'visit.submit': z.object({ visitId: uuid }),
  'inspection.record': z.object({
    inspectionId: uuid,
    unitId: uuid,
    visitId: uuid.nullable(),
    service: z.enum(RECORDABLE_SERVICES),
    items: z.array(checklistResult).min(1).max(40),
    note,
  }),
  'deficiency.record': z.object({
    deficiencyId: uuid,
    unitId: uuid,
    visitId: uuid.nullable(),
    inspectionId: uuid.nullable(),
    type: z.enum(DEFICIENCY_TYPES),
    severity: z.enum(SEVERITIES),
    note,
    photoIds,
  }),
  'deficiency.fix': z.object({
    deficiencyId: uuid,
    note,
    parts: z
      .array(z.object({ name: z.string().trim().min(1).max(160), quantity: z.number().int().min(1).max(1000) }))
      .max(20),
  }),
  'unit.create': newUnit.extend({ unitId: uuid, siteId: uuid, photoIds }),
  'unit.update': z.object({
    unitId: uuid,
    changes: unitFields.partial(),
    /** What the phone saw before the edit, so the server can tell when two offline edits collided. */
    base: unitFields.partial(),
  }),
  'unit.assign_tag': z.object({ unitId: uuid, tagCode }),
  'unit.missing': z.object({ unitId: uuid, visitId: uuid.nullable(), deficiencyId: uuid, note, photoIds }),
  'unit.swap': z.object({ oldUnitId: uuid, newUnitId: uuid, newUnit: newUnit.nullable() }),
  'signature.capture': z.object({
    signatureId: uuid,
    visitId: uuid,
    role: z.enum(['customer', 'technician']),
    signerName: z.string().trim().min(1).max(120),
    fileId: uuid,
  }),
} as const;
export type OperationType = keyof typeof payloads;
export const OPERATION_TYPES = Object.keys(payloads) as OperationType[];
export type OperationPayload<T extends OperationType> = z.infer<(typeof payloads)[T]>;
export type OperationInput<T extends OperationType> = z.input<(typeof payloads)[T]>;

export const operationEnvelope = z.object({
  opId: uuid,
  type: z.string().max(60),
  /** When the work was done, by the phone's clock. Reports use this time. */
  deviceTime: z.iso.datetime(),
  payload: z.unknown(),
});
export type OperationEnvelope = z.infer<typeof operationEnvelope>;
export type Operation = {
  [T in OperationType]: { opId: string; type: T; deviceTime: string; payload: OperationPayload<T> };
}[OperationType];

/** Parses one operation. A bad one is rejected on its own, so it never blocks the rest of the batch. */
export function parseOperation(
  envelope: OperationEnvelope,
): { ok: true; op: Operation } | { ok: false; reason: string } {
  const schema = (payloads as Record<string, z.ZodType>)[envelope.type];
  if (!schema) return { ok: false, reason: `Unknown operation ${envelope.type}` };
  const result = schema.safeParse(envelope.payload);
  if (!result.success) {
    const issue = result.error.issues[0];
    return { ok: false, reason: `${issue?.path.join('.') || 'payload'}: ${issue?.message ?? 'invalid'}` };
  }
  return { ok: true, op: { ...envelope, type: envelope.type, payload: result.data } as Operation };
}

export const pushInput = z.object({
  protocol: z.number().int(),
  deviceId: uuid,
  /** The phone's clock at the moment of sending, compared with the server's to find a wrong clock. */
  sentAt: z.iso.datetime(),
  operations: z.array(operationEnvelope).min(1).max(MAX_PUSH_OPERATIONS),
});
export type PushInput = z.infer<typeof pushInput>;

export const REJECTION_CODES = ['invalid', 'not_found', 'forbidden', 'tag_in_use', 'conflict'] as const;
export type RejectionCode = (typeof REJECTION_CODES)[number];
export type OperationResult =
  | { opId: string; status: 'applied' | 'already_applied' }
  | { opId: string; status: 'rejected'; code: RejectionCode; reason: string };
export interface PushResponse {
  results: OperationResult[];
  serverTime: string;
}

/* Records the phone keeps. Everything here is read-only on the phone except through operations. */
export interface SyncSite {
  id: string;
  customerId: string;
  customerName: string;
  name: string;
  address: string;
  lat: number | null;
  lng: number | null;
  accessNotes: string;
  hours: string;
  /** The site's or its customer's rule set. null means the company default. */
  ruleSetId: string | null;
  contacts: { name: string; email: string; phone: string }[];
}
export interface SyncUnit extends UnitFields {
  id: string;
  siteId: string;
  tagCode: string | null;
  status: UnitStatus;
  /** Dates each service was last recorded, before `satisfiedBy` is applied. */
  lastDone: Partial<Record<Service, string>>;
}
export interface SyncVisit {
  id: string;
  siteId: string;
  scheduledOn: string;
  status: VisitStatus;
  notes: string;
  checkedInAt: string | null;
  submittedAt: string | null;
  routeOrder: number;
}
export interface SyncDeficiency {
  id: string;
  unitId: string;
  siteId: string;
  type: DeficiencyType;
  severity: Severity;
  note: string;
  status: DeficiencyStatus;
  recordedAt: string;
}
export interface SyncRuleSet {
  id: string;
  name: string;
  codeEdition: string;
  version: number;
  rules: Rules;
}
export interface SyncPriceItem {
  id: string;
  name: string;
  kind: PriceKind;
  unitPriceCents: number;
}
export interface SyncInspectionSummary {
  id: string;
  unitId: string;
  siteId: string;
  service: RecordableService;
  passed: boolean;
  performedAt: string;
  technicianName: string;
}
export interface PullResponse {
  cursor: string;
  serverTime: string;
  today: string;
  minimumProtocol: number;
  company: { name: string; timezone: string; defaultRuleSetId: string | null };
  user: { id: string; name: string; licenseNumber: string };
  /** The device's copy is out of date as a whole: replace it with this answer. */
  reset: boolean;
  /** Sites this device should drop: the technician no longer has a visit there. */
  removedSiteIds: string[];
  sites: SyncSite[];
  units: SyncUnit[];
  /** The complete list every time, so reassigned and cancelled visits disappear. */
  visits: SyncVisit[];
  deficiencies: SyncDeficiency[];
  inspections: SyncInspectionSummary[];
  /** The complete lists, or null when nothing in them changed. */
  ruleSets: SyncRuleSet[] | null;
  priceItems: SyncPriceItem[] | null;
}
