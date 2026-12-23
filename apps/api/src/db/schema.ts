import type {
  DeficiencyStatus,
  DeficiencyType,
  ExtinguisherType,
  Frequency,
  LastDone,
  Plan,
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
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  customType,
  date,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';

const xid8 = customType<{ data: string }>({ dataType: () => 'xid8' });

const id = () => uuid('id').primaryKey().defaultRandom();
const at = (name: string) => timestamp(name, { withTimezone: true });
const stamps = {
  createdAt: at('created_at').notNull().defaultNow(),
  updatedAt: at('updated_at').notNull().defaultNow(),
};
const str = (name: string) => text(name).notNull().default('');
/** The transaction that last wrote the row, kept by a trigger. Phones pull rows changed since their cursor. */
const syncXid = () =>
  xid8('sync_xid')
    .notNull()
    .default(sql`pg_current_xact_id()`);

/** The tenant root, with the company's own subscription to this product. */
export const company = pgTable('company', {
  id: id(),
  name: text('name').notNull(),
  address: str('address'),
  phone: str('phone'),
  email: str('email'),
  licenseNumbers: str('license_numbers'),
  timezone: text('timezone').notNull(),
  brandColor: text('brand_color').notNull().default('#9f2d20'),
  logoFileId: uuid('logo_file_id'),
  defaultRuleSetId: uuid('default_rule_set_id'),
  visitReminders: boolean('visit_reminders').notNull().default(true),
  nextQuoteNumber: integer('next_quote_number').notNull().default(1001),
  plan: text('plan').$type<Plan>().notNull().default('team'),
  subscriptionStatus: text('subscription_status').$type<SubscriptionStatus>().notNull().default('trialing'),
  trialEndsAt: at('trial_ends_at').notNull(),
  pastDueSince: at('past_due_since'),
  currentPeriodEnd: at('current_period_end'),
  stripeCustomerId: text('stripe_customer_id').unique(),
  stripeSubscriptionId: text('stripe_subscription_id').unique(),
  syncXid: syncXid(),
  ...stamps,
});

const companyId = () =>
  uuid('company_id')
    .notNull()
    .references(() => company.id);
/**
 * A reference that must stay inside the company. Foreign keys are checked outside row-level security, so the company is
 * part of the key.
 */
const within = (
  table: { companyId: AnyPgColumn },
  column: AnyPgColumn,
  parent: { id: AnyPgColumn; companyId: AnyPgColumn },
) => foreignKey({ columns: [column, table.companyId], foreignColumns: [parent.id, parent.companyId] });

export const appUser = pgTable(
  'app_user',
  {
    id: id(),
    companyId: companyId(),
    email: text('email').notNull().unique(),
    name: text('name').notNull(),
    role: text('role').$type<Role>().notNull(),
    passwordHash: text('password_hash'),
    totpSecret: text('totp_secret'),
    totpEnabled: boolean('totp_enabled').notNull().default(false),
    /** The last accepted time step, so a code works once. */
    totpLastStep: bigint('totp_last_step', { mode: 'number' }).notNull().default(0),
    emailVerifiedAt: at('email_verified_at'),
    licenseNumber: str('license_number'),
    licenseExpiresOn: date('license_expires_on', { mode: 'string' }),
    licenseAlertedFor: date('license_alerted_for', { mode: 'string' }),
    active: boolean('active').notNull().default(true),
    failedLogins: integer('failed_logins').notNull().default(0),
    lockedUntil: at('locked_until'),
    deletedAt: at('deleted_at'),
    ...stamps,
  },
  (t) => [unique('app_user_tenant').on(t.id, t.companyId), index().on(t.companyId)],
);

export const portalUser = pgTable(
  'portal_user',
  { id: id(), companyId: companyId(), email: text('email').notNull(), name: text('name').notNull(), ...stamps },
  (t) => [unique().on(t.companyId, t.email), unique('portal_user_tenant').on(t.id, t.companyId), index().on(t.email)],
);

export const session = pgTable(
  'session',
  {
    id: id(),
    companyId: companyId(),
    userId: uuid('user_id').references(() => appUser.id),
    portalUserId: uuid('portal_user_id').references(() => portalUser.id),
    secretHash: text('secret_hash').notNull(),
    /** The replaced refresh token stays usable for a while, so a lost answer does not end the session. */
    previousHash: text('previous_hash'),
    rotatedAt: at('rotated_at').notNull().defaultNow(),
    /** A phone may lose the answer in a basement and only ask again hours later. */
    mobile: boolean('mobile').notNull().default(false),
    userAgent: str('user_agent'),
    expiresAt: at('expires_at').notNull(),
    revokedAt: at('revoked_at'),
    ...stamps,
  },
  (t) => [index().on(t.userId), index().on(t.portalUserId)],
);

/** One-time links: email verification, password reset, invites, portal sign-in. Only the hash is stored. */
export const authToken = pgTable('auth_token', {
  id: id(),
  companyId: companyId(),
  kind: text('kind').$type<'verify_email' | 'reset_password' | 'invite' | 'magic_link'>().notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  userId: uuid('user_id').references(() => appUser.id),
  portalUserId: uuid('portal_user_id').references(() => portalUser.id),
  expiresAt: at('expires_at').notNull(),
  usedAt: at('used_at'),
  ...stamps,
});

export const ruleSet = pgTable(
  'rule_set',
  {
    id: id(),
    companyId: companyId(),
    name: text('name').notNull(),
    source: text('source').notNull(),
    codeEdition: text('code_edition').notNull(),
    version: integer('version').notNull().default(1),
    rules: jsonb('rules').$type<Rules>().notNull(),
    syncXid: syncXid(),
    ...stamps,
  },
  (t) => [unique('rule_set_tenant').on(t.id, t.companyId)],
);
export const ruleSetVersion = pgTable(
  'rule_set_version',
  {
    id: id(),
    companyId: companyId(),
    ruleSetId: uuid('rule_set_id').notNull(),
    version: integer('version').notNull(),
    name: text('name').notNull(),
    source: text('source').notNull(),
    codeEdition: text('code_edition').notNull(),
    rules: jsonb('rules').$type<Rules>().notNull(),
    changedBy: text('changed_by').notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [within(t, t.ruleSetId, ruleSet), unique().on(t.ruleSetId, t.version)],
);

export const customer = pgTable(
  'customer',
  {
    id: id(),
    companyId: companyId(),
    name: text('name').notNull(),
    billingName: str('billing_name'),
    billingEmail: str('billing_email'),
    billingAddress: str('billing_address'),
    paymentTermsDays: integer('payment_terms_days').notNull().default(30),
    ruleSetId: uuid('rule_set_id'),
    archivedAt: at('archived_at'),
    ...stamps,
  },
  (t) => [
    unique('customer_tenant').on(t.id, t.companyId),
    within(t, t.ruleSetId, ruleSet),
    index().on(t.companyId, t.name),
  ],
);

export const site = pgTable(
  'site',
  {
    id: id(),
    companyId: companyId(),
    customerId: uuid('customer_id').notNull(),
    name: text('name').notNull(),
    address: text('address').notNull(),
    lat: doublePrecision('lat'),
    lng: doublePrecision('lng'),
    accessNotes: str('access_notes'),
    hours: str('hours'),
    ruleSetId: uuid('rule_set_id'),
    archivedAt: at('archived_at'),
    syncXid: syncXid(),
    ...stamps,
  },
  (t) => [
    unique('site_tenant').on(t.id, t.companyId),
    within(t, t.customerId, customer),
    within(t, t.ruleSetId, ruleSet),
    index().on(t.companyId, t.name),
    index().on(t.customerId),
  ],
);

export const siteContact = pgTable(
  'site_contact',
  {
    id: id(),
    companyId: companyId(),
    siteId: uuid('site_id').notNull(),
    name: text('name').notNull(),
    email: text('email').notNull(),
    phone: str('phone'),
    receivesReports: boolean('receives_reports').notNull().default(true),
    portalUserId: uuid('portal_user_id'),
    ...stamps,
  },
  (t) => [
    within(t, t.siteId, site),
    within(t, t.portalUserId, portalUser),
    unique().on(t.siteId, t.email),
    index().on(t.portalUserId),
  ],
);

export const unit = pgTable(
  'unit',
  {
    id: id(),
    companyId: companyId(),
    siteId: uuid('site_id').notNull(),
    tagCode: text('tag_code'),
    type: text('type').$type<ExtinguisherType>().notNull(),
    rating: str('rating'),
    size: str('size'),
    manufacturer: str('manufacturer'),
    serial: str('serial'),
    manufacturedOn: date('manufactured_on', { mode: 'string' }),
    inServiceOn: date('in_service_on', { mode: 'string' }),
    building: str('building'),
    floor: str('floor'),
    room: str('room'),
    spot: str('spot'),
    photoIds: uuid('photo_ids').array().notNull().default([]),
    /** Service dates from before this system, entered by the office or imported. */
    baseline: jsonb('baseline').$type<LastDone>().notNull().default({}),
    /** Worked out from events and inspections; never edited. */
    status: text('status').$type<UnitStatus>().notNull().default('in_service'),
    lastDone: jsonb('last_done').$type<LastDone>().notNull().default({}),
    syncXid: syncXid(),
    ...stamps,
  },
  (t) => [
    unique('unit_tenant').on(t.id, t.companyId),
    within(t, t.siteId, site),
    index().on(t.siteId),
    index().on(t.companyId, t.status),
  ],
);
/** Every code ever used in a company. Retired codes stay, so a code is never reused. */
export const unitTag = pgTable(
  'unit_tag',
  {
    companyId: companyId(),
    code: text('code').notNull(),
    unitId: uuid('unit_id').notNull(),
    assignedAt: at('assigned_at').notNull().defaultNow(),
    retiredAt: at('retired_at'),
  },
  (t) => [primaryKey({ columns: [t.companyId, t.code] }), within(t, t.unitId, unit)],
);
export const unitEvent = pgTable(
  'unit_event',
  {
    id: id(),
    companyId: companyId(),
    unitId: uuid('unit_id').notNull(),
    kind: text('kind').$type<UnitEventKind>().notNull(),
    occurredAt: at('occurred_at').notNull(),
    actorId: uuid('actor_id'),
    actorName: text('actor_name').notNull(),
    summary: str('summary'),
    data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [within(t, t.unitId, unit), index().on(t.unitId, t.occurredAt)],
);
export const unitFieldChange = pgTable(
  'unit_field_change',
  {
    id: id(),
    companyId: companyId(),
    unitId: uuid('unit_id').notNull(),
    field: text('field').notNull(),
    oldValue: text('old_value'),
    newValue: text('new_value'),
    changedAt: at('changed_at').notNull(),
    changedBy: text('changed_by').notNull(),
    /** false when a later edit had already won. The value is kept as history. */
    applied: boolean('applied').notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [within(t, t.unitId, unit), index().on(t.unitId, t.field, t.changedAt)],
);
export const serviceDue = pgTable(
  'service_due',
  {
    companyId: companyId(),
    unitId: uuid('unit_id').notNull(),
    service: text('service').$type<Service>().notNull(),
    lastDoneOn: date('last_done_on', { mode: 'string' }),
    dueOn: date('due_on', { mode: 'string' }),
    dueSoonDays: integer('due_soon_days').notNull(),
  },
  (t) => [primaryKey({ columns: [t.unitId, t.service] }), within(t, t.unitId, unit), index().on(t.companyId, t.dueOn)],
);

export const serviceAgreement = pgTable(
  'service_agreement',
  {
    id: id(),
    companyId: companyId(),
    siteId: uuid('site_id').notNull(),
    technicianId: uuid('technician_id'),
    frequency: text('frequency').$type<Frequency>().notNull(),
    nextVisitOn: date('next_visit_on', { mode: 'string' }).notNull(),
    notes: str('notes'),
    active: boolean('active').notNull().default(true),
    ...stamps,
  },
  (t) => [within(t, t.siteId, site), within(t, t.technicianId, appUser), index().on(t.siteId)],
);

export const visit = pgTable(
  'visit',
  {
    id: id(),
    companyId: companyId(),
    siteId: uuid('site_id').notNull(),
    technicianId: uuid('technician_id'),
    agreementId: uuid('agreement_id').references(() => serviceAgreement.id),
    scheduledOn: date('scheduled_on', { mode: 'string' }).notNull(),
    status: text('status').$type<VisitStatus>().notNull().default('scheduled'),
    notes: str('notes'),
    routeOrder: integer('route_order').notNull().default(0),
    checkedInAt: at('checked_in_at'),
    checkInLat: doublePrecision('check_in_lat'),
    checkInLng: doublePrecision('check_in_lng'),
    checkedOutAt: at('checked_out_at'),
    submittedAt: at('submitted_at'),
    submittedById: uuid('submitted_by_id'),
    reminderSentAt: at('reminder_sent_at'),
    ...stamps,
  },
  (t) => [
    unique('visit_tenant').on(t.id, t.companyId),
    within(t, t.siteId, site),
    within(t, t.technicianId, appUser),
    uniqueIndex('visit_agreement_day').on(t.agreementId, t.scheduledOn),
    index().on(t.companyId, t.scheduledOn),
    index().on(t.technicianId, t.status),
    index().on(t.siteId),
  ],
);

/** Append-only, enforced by a trigger. A correction is a new row that points to the one it replaces. */
export const inspection = pgTable(
  'inspection',
  {
    id: uuid('id').primaryKey(),
    companyId: companyId(),
    unitId: uuid('unit_id').notNull(),
    visitId: uuid('visit_id'),
    technicianId: uuid('technician_id').notNull(),
    technicianName: text('technician_name').notNull(),
    licenseNumber: str('license_number'),
    service: text('service').$type<RecordableService>().notNull(),
    passed: boolean('passed').notNull(),
    items: jsonb('items').$type<{ key: string; passed: boolean; note: string }[]>().notNull(),
    note: str('note'),
    /** The phone's time of the work. Reports use it. */
    performedAt: at('performed_at').notNull(),
    receivedAt: at('received_at').notNull().defaultNow(),
    correctsId: uuid('corrects_id').unique(),
    correctionReason: text('correction_reason'),
    syncXid: syncXid(),
  },
  (t) => [
    unique('inspection_tenant').on(t.id, t.companyId),
    within(t, t.unitId, unit),
    within(t, t.visitId, visit),
    within(t, t.technicianId, appUser),
    index().on(t.unitId, t.performedAt),
    index().on(t.visitId),
    index().on(t.companyId, t.performedAt),
  ],
);

export const deficiency = pgTable(
  'deficiency',
  {
    id: uuid('id').primaryKey(),
    companyId: companyId(),
    unitId: uuid('unit_id').notNull(),
    visitId: uuid('visit_id'),
    inspectionId: uuid('inspection_id'),
    type: text('type').$type<DeficiencyType>().notNull(),
    severity: text('severity').$type<Severity>().notNull(),
    note: str('note'),
    photoIds: uuid('photo_ids').array().notNull().default([]),
    status: text('status').$type<DeficiencyStatus>().notNull().default('open'),
    recordedAt: at('recorded_at').notNull(),
    recordedBy: text('recorded_by').notNull(),
    fixedAt: at('fixed_at'),
    fixedBy: text('fixed_by'),
    fixNote: str('fix_note'),
    parts: jsonb('parts').$type<{ name: string; quantity: number }[]>().notNull().default([]),
    syncXid: syncXid(),
    ...stamps,
  },
  (t) => [
    unique('deficiency_tenant').on(t.id, t.companyId),
    within(t, t.unitId, unit),
    within(t, t.visitId, visit),
    index().on(t.companyId, t.status),
    index().on(t.unitId),
    index().on(t.visitId),
  ],
);

export const file = pgTable(
  'file',
  {
    id: uuid('id').primaryKey(),
    companyId: companyId(),
    kind: text('kind').$type<'photo' | 'signature' | 'logo' | 'report' | 'quote'>().notNull(),
    contentType: text('content_type').notNull().default('image/jpeg'),
    sizeBytes: integer('size_bytes'),
    storageKey: text('storage_key').notNull().unique(),
    status: text('status').$type<'pending' | 'uploaded'>().notNull().default('pending'),
    uploadedAt: at('uploaded_at'),
    ...stamps,
  },
  (t) => [unique('file_tenant').on(t.id, t.companyId)],
);

export const signature = pgTable(
  'signature',
  {
    id: uuid('id').primaryKey(),
    companyId: companyId(),
    visitId: uuid('visit_id').notNull(),
    role: text('role').$type<'customer' | 'technician'>().notNull(),
    signerName: text('signer_name').notNull(),
    licenseNumber: str('license_number'),
    fileId: uuid('file_id').notNull(),
    signedAt: at('signed_at').notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [within(t, t.visitId, visit), within(t, t.fileId, file), index().on(t.visitId)],
);

export const report = pgTable(
  'report',
  {
    id: id(),
    companyId: companyId(),
    visitId: uuid('visit_id').notNull(),
    version: integer('version').notNull(),
    fileId: uuid('file_id').notNull(),
    sentTo: text('sent_to').array().notNull().default([]),
    sentAt: at('sent_at'),
    ...stamps,
  },
  (t) => [within(t, t.visitId, visit), within(t, t.fileId, file), unique().on(t.visitId, t.version)],
);

export const priceItem = pgTable(
  'price_item',
  {
    id: id(),
    companyId: companyId(),
    name: text('name').notNull(),
    kind: text('kind').$type<PriceKind>().notNull(),
    unitPriceCents: integer('unit_price_cents').notNull(),
    active: boolean('active').notNull().default(true),
    syncXid: syncXid(),
    ...stamps,
  },
  (t) => [unique('price_item_tenant').on(t.id, t.companyId), index().on(t.companyId)],
);

export const quote = pgTable(
  'quote',
  {
    id: id(),
    companyId: companyId(),
    siteId: uuid('site_id').notNull(),
    number: integer('number').notNull(),
    status: text('status').$type<QuoteStatus>().notNull().default('draft'),
    currency: text('currency').notNull().default('USD'),
    totalCents: integer('total_cents').notNull(),
    note: str('note'),
    validDays: integer('valid_days').notNull(),
    expiresOn: date('expires_on', { mode: 'string' }),
    /** Random link token, stored only as a hash. Sending again replaces it, which revokes the old link. */
    linkHash: text('link_hash').unique(),
    sentTo: text('sent_to').array().notNull().default([]),
    sentAt: at('sent_at'),
    expiryReminderAt: at('expiry_reminder_at'),
    decidedBy: text('decided_by'),
    decidedAt: at('decided_at'),
    decisionIp: text('decision_ip'),
    declineReason: text('decline_reason'),
    ...stamps,
  },
  (t) => [
    unique('quote_tenant').on(t.id, t.companyId),
    unique().on(t.companyId, t.number),
    within(t, t.siteId, site),
    index().on(t.companyId, t.status),
  ],
);
export const quoteLine = pgTable(
  'quote_line',
  {
    id: id(),
    companyId: companyId(),
    quoteId: uuid('quote_id').notNull(),
    position: integer('position').notNull(),
    deficiencyId: uuid('deficiency_id'),
    priceItemId: uuid('price_item_id'),
    description: text('description').notNull(),
    quantity: integer('quantity').notNull(),
    unitPriceCents: integer('unit_price_cents').notNull(),
    approved: boolean('approved'),
  },
  (t) => [
    unique('quote_line_tenant').on(t.id, t.companyId),
    within(t, t.quoteId, quote),
    within(t, t.deficiencyId, deficiency),
    within(t, t.priceItemId, priceItem),
    index().on(t.quoteId),
    index().on(t.deficiencyId),
  ],
);
export const workOrder = pgTable(
  'work_order',
  {
    id: id(),
    companyId: companyId(),
    quoteLineId: uuid('quote_line_id').notNull().unique(),
    siteId: uuid('site_id').notNull(),
    visitId: uuid('visit_id'),
    status: text('status').$type<'to_schedule' | 'scheduled' | 'done'>().notNull().default('to_schedule'),
    ...stamps,
  },
  (t) => [
    within(t, t.quoteLineId, quoteLine),
    within(t, t.siteId, site),
    within(t, t.visitId, visit),
    index().on(t.companyId, t.status),
  ],
);

export const serviceRequest = pgTable(
  'service_request',
  {
    id: id(),
    companyId: companyId(),
    siteId: uuid('site_id').notNull(),
    portalUserId: uuid('portal_user_id').notNull(),
    message: text('message').notNull(),
    resolvedAt: at('resolved_at'),
    ...stamps,
  },
  (t) => [within(t, t.siteId, site), within(t, t.portalUserId, portalUser)],
);

/** Things the office is asked to look at: double inspections, colliding edits, wrong phone clocks. */
export const reviewFlag = pgTable(
  'review_flag',
  {
    id: id(),
    companyId: companyId(),
    kind: text('kind').$type<'double_inspection' | 'edit_collision' | 'clock_wrong'>().notNull(),
    unitId: uuid('unit_id'),
    visitId: uuid('visit_id'),
    detail: text('detail').notNull(),
    resolvedAt: at('resolved_at'),
    resolvedBy: text('resolved_by'),
    ...stamps,
  },
  (t) => [within(t, t.unitId, unit), index().on(t.companyId, t.resolvedAt)],
);

export const device = pgTable(
  'device',
  {
    id: uuid('id').primaryKey(),
    companyId: companyId(),
    userId: uuid('user_id').notNull(),
    name: str('name'),
    lastPullAt: at('last_pull_at'),
    lastPushAt: at('last_push_at'),
    operations: integer('operations').notNull().default(0),
    ...stamps,
  },
  (t) => [within(t, t.userId, appUser)],
);
/** One row per applied operation. The primary key is what makes a push exactly-once. */
export const syncOperation = pgTable(
  'sync_operation',
  {
    companyId: companyId(),
    opId: uuid('op_id').notNull(),
    deviceId: uuid('device_id').notNull(),
    userId: uuid('user_id').notNull(),
    type: text('type').notNull(),
    deviceTime: at('device_time').notNull(),
    payload: jsonb('payload').notNull(),
    appliedAt: at('applied_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.companyId, t.opId] }), index().on(t.deviceId)],
);

export const auditLog = pgTable(
  'audit_log',
  {
    id: id(),
    companyId: companyId(),
    actorId: uuid('actor_id'),
    actorName: text('actor_name').notNull(),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id'),
    before: jsonb('before'),
    after: jsonb('after'),
    ip: str('ip'),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [index().on(t.companyId, t.createdAt)],
);

export const idempotencyKey = pgTable(
  'idempotency_key',
  {
    companyId: companyId(),
    key: text('key').notNull(),
    scope: text('scope').notNull(),
    response: jsonb('response'),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.companyId, t.scope, t.key] })],
);

/** Not tenant data: Stripe events are stored before the company is known. */
export const stripeEvent = pgTable('stripe_event', {
  id: text('id').primaryKey(),
  type: text('type').notNull(),
  payload: jsonb('payload').notNull(),
  receivedAt: at('received_at').notNull().defaultNow(),
  processedAt: at('processed_at'),
});
