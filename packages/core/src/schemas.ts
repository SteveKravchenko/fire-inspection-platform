import { z } from 'zod';
import { DEFICIENCY_TYPES, EXTINGUISHER_TYPES, FREQUENCIES, PRICE_KINDS, RECORDABLE_SERVICES, ROLES } from './enums';
import { isCalendarDate, isTimeZone } from './dates';
import { rulesSchema } from './rules';
import { PLANS } from './plans';

export const uuid = z.uuid();
export const isoDate = z.string().refine(isCalendarDate, 'Use a real date as YYYY-MM-DD');
export const email = z.string().trim().toLowerCase().max(254).pipe(z.email());
export const phone = z.string().trim().max(40);
const text = (max: number) => z.string().trim().max(max);
const required = (max: number) => z.string().trim().min(1, 'Required').max(max);
export const password = z.string().min(12, 'Use at least 12 characters').max(200);
const cents = z.number().int().min(0).max(100_000_000);

/** Barcodes and QR tags, including tags already printed by other vendors. */
export const tagCode = z
  .string()
  .trim()
  .min(3)
  .max(200)
  .regex(/^[\x21-\x7e][\x20-\x7e]*$/, 'Only plain characters');

export const signupInput = z.object({
  companyName: required(120),
  name: required(120),
  email,
  password,
  timezone: z.string().refine(isTimeZone, 'Unknown time zone').default('America/New_York'),
  acceptTerms: z.literal(true, 'Accept the terms to continue'),
});
export const loginInput = z.object({ email, password: z.string().min(1).max(200) });
export const totpInput = z.object({
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Enter the 6-digit code'),
});
export const emailInput = z.object({ email });
export const tokenInput = z.object({ token: z.string().min(20).max(200) });
export const resetInput = tokenInput.extend({ password });
export const acceptInviteInput = tokenInput.extend({ name: required(120), password });

export const companyInput = z.object({
  name: required(120),
  address: text(300),
  phone,
  email: email.or(z.literal('')),
  licenseNumbers: text(300),
  timezone: z.string().refine(isTimeZone, 'Unknown time zone'),
  brandColor: z.string().regex(/^#[0-9a-f]{6}$/i, 'Use a color like #1f4e79'),
  defaultRuleSetId: uuid.nullable(),
  visitReminders: z.boolean(),
});

export const licenseFields = z.object({ licenseNumber: text(80), licenseExpiresOn: isoDate.nullable() });
export const inviteInput = z
  .object({ email, name: required(120), role: z.enum(ROLES) })
  .extend(licenseFields.partial().shape);
export const userUpdateInput = z
  .object({ name: required(120), role: z.enum(ROLES), active: z.boolean() })
  .extend(licenseFields.shape)
  .partial();

export const customerInput = z.object({
  name: required(160),
  billingName: text(120).default(''),
  billingEmail: email.or(z.literal('')).default(''),
  billingAddress: text(300).default(''),
  paymentTermsDays: z.number().int().min(0).max(180).default(30),
  ruleSetId: uuid.nullable().default(null),
});
export const siteInput = z.object({
  customerId: uuid,
  name: required(160),
  address: required(300),
  lat: z.number().min(-90).max(90).nullable().default(null),
  lng: z.number().min(-180).max(180).nullable().default(null),
  accessNotes: text(2000).default(''),
  hours: text(300).default(''),
  ruleSetId: uuid.nullable().default(null),
});
export const contactInput = z.object({
  siteId: uuid,
  name: required(120),
  email,
  phone: phone.default(''),
  receivesReports: z.boolean().default(true),
  portalAccess: z.boolean().default(true),
});

const place = { building: text(120), floor: text(60), room: text(120), spot: text(200) };
const unitDetails = {
  type: z.enum(EXTINGUISHER_TYPES),
  rating: text(40),
  size: text(40),
  manufacturer: text(120),
  serial: text(120),
  manufacturedOn: isoDate.nullable(),
  inServiceOn: isoDate.nullable(),
};
/** Fields of a unit that can be edited. The last edit of each field wins and the earlier value stays in history. */
export const unitFields = z.object({ ...unitDetails, ...place });
export type UnitFields = z.infer<typeof unitFields>;
export const UNIT_PLACE_FIELDS = ['building', 'floor', 'room', 'spot'] as const;

export const newUnit = z.object({
  tagCode: tagCode.nullable().default(null),
  type: unitDetails.type,
  rating: unitDetails.rating.default(''),
  size: unitDetails.size.default(''),
  manufacturer: unitDetails.manufacturer.default(''),
  serial: unitDetails.serial.default(''),
  manufacturedOn: unitDetails.manufacturedOn.default(null),
  inServiceOn: unitDetails.inServiceOn.default(null),
  building: place.building.default(''),
  floor: place.floor.default(''),
  room: place.room.default(''),
  spot: place.spot.default(''),
});
export const baselineInput = z.partialRecord(z.enum(RECORDABLE_SERVICES), isoDate);
export const unitInput = newUnit.extend({ siteId: uuid, baseline: baselineInput.default({}) });
export const unitUpdateInput = unitFields.partial();
export const bulkUnitInput = z.object({
  unitIds: z.array(uuid).min(1).max(500),
  changes: unitFields.pick({ type: true, building: true, floor: true, room: true }).partial(),
});
export const assignTagInput = z.object({ tagCode });

export const importInput = z.object({
  csv: z.string().min(1).max(5_000_000),
  mapping: z.record(z.string(), z.string()),
  dryRun: z.boolean().default(true),
});
/** Columns the importer understands. `mapping` says which column of the file feeds which field. */
export const IMPORT_FIELDS = [
  { key: 'customer', label: 'Customer', required: true },
  { key: 'site', label: 'Site name', required: true },
  { key: 'address', label: 'Site address', required: true },
  { key: 'contactName', label: 'Contact name' },
  { key: 'contactEmail', label: 'Contact email' },
  { key: 'contactPhone', label: 'Contact phone' },
  { key: 'tagCode', label: 'Tag code' },
  { key: 'type', label: 'Extinguisher type' },
  { key: 'rating', label: 'Rating' },
  { key: 'size', label: 'Size' },
  { key: 'manufacturer', label: 'Manufacturer' },
  { key: 'serial', label: 'Serial number' },
  { key: 'manufacturedOn', label: 'Manufacture date' },
  { key: 'building', label: 'Building' },
  { key: 'floor', label: 'Floor' },
  { key: 'room', label: 'Room' },
  { key: 'lastMonthly', label: 'Last monthly inspection' },
  { key: 'lastAnnual', label: 'Last annual maintenance' },
  { key: 'lastSixYear', label: 'Last six-year maintenance' },
  { key: 'lastHydrostatic', label: 'Last hydrostatic test' },
] as const satisfies readonly { key: string; label: string; required?: boolean }[];

export const ruleSetInput = z.object({
  name: required(120),
  source: required(200),
  codeEdition: required(40),
  rules: rulesSchema,
});

export const visitInput = z.object({
  siteId: uuid,
  technicianId: uuid.nullable(),
  scheduledOn: isoDate,
  notes: text(1000).default(''),
});
export const visitUpdateInput = visitInput
  .omit({ siteId: true })
  .extend({ status: z.enum(['scheduled', 'cancelled']) })
  .partial();
export const bulkVisitInput = z.object({
  siteIds: z.array(uuid).min(1).max(100),
  technicianId: uuid.nullable(),
  scheduledOn: isoDate,
});
export const agreementInput = z.object({
  siteId: uuid,
  technicianId: uuid.nullable().default(null),
  frequency: z.enum(FREQUENCIES),
  nextVisitOn: isoDate,
  notes: text(500).default(''),
  active: z.boolean().default(true),
});

export const checklistResult = z.object({
  key: z.string().min(1).max(60),
  passed: z.boolean(),
  note: text(500).default(''),
});
export const correctionInput = z.object({
  reason: required(500),
  items: z.array(checklistResult).min(1).max(40),
  note: text(2000).default(''),
});

export const priceItemInput = z.object({
  name: required(160),
  kind: z.enum(PRICE_KINDS),
  unitPriceCents: cents,
  active: z.boolean().default(true),
});
export const quoteLineInput = z.object({
  deficiencyId: uuid.nullable().default(null),
  priceItemId: uuid.nullable().default(null),
  description: required(300),
  quantity: z.number().int().min(1).max(1000),
  unitPriceCents: cents,
});
export const quoteInput = z.object({
  siteId: uuid,
  lines: z.array(quoteLineInput).min(1).max(100),
  note: text(1000).default(''),
  validDays: z.number().int().min(1).max(180).default(30),
});
export const sendInput = z.object({ to: z.array(email).min(1).max(10) });

export const approveQuoteInput = z.object({
  approvedLineIds: z.array(uuid).min(1).max(100),
  signerName: required(120),
  consent: z.literal(true, 'Confirm that you approve this work'),
});
export const declineQuoteInput = z.object({ reason: required(1000), signerName: required(120) });
export const serviceRequestInput = z.object({ siteId: uuid, message: required(2000) });

export const checkoutInput = z.object({ plan: z.enum(PLANS), interval: z.enum(['month', 'year']) });

/** Photos are compressed on the phone, so anything larger is a mistake. */
export const MAX_FILE_BYTES = 8 * 1024 * 1024;
export const presignInput = z.object({
  fileId: uuid,
  kind: z.enum(['photo', 'signature', 'logo']),
  contentType: z.enum(['image/jpeg', 'image/png']),
  sizeBytes: z.number().int().min(1).max(MAX_FILE_BYTES),
});

export const deficiencyFilter = z.enum(DEFICIENCY_TYPES);
