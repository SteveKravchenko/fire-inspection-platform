/** Working product name. The real name and domain are still open (see docs/SCOPE.md). */
export const APP_NAME = 'TagRound';

export const ROLES = ['owner', 'office', 'technician'] as const;
export type Role = (typeof ROLES)[number];

export const EXTINGUISHER_TYPES = [
  'dry_chemical',
  'dry_chemical_stainless',
  'dry_chemical_cartridge',
  'clean_agent',
  'co2',
  'water',
  'foam',
  'wet_chemical',
  'nonrechargeable',
] as const;
export type ExtinguisherType = (typeof EXTINGUISHER_TYPES)[number];

export const TYPE_LABELS: Record<ExtinguisherType, string> = {
  dry_chemical: 'Dry chemical, stored pressure',
  dry_chemical_stainless: 'Dry chemical, stainless steel shell',
  dry_chemical_cartridge: 'Dry chemical, cartridge operated',
  clean_agent: 'Clean agent',
  co2: 'Carbon dioxide',
  water: 'Water',
  foam: 'Foam',
  wet_chemical: 'Wet chemical (Class K)',
  nonrechargeable: 'Nonrechargeable (disposable)',
};

/** Services a technician can record. `replace` is only ever due, never recorded: it is met by a swap or removal. */
export const RECORDABLE_SERVICES = ['monthly', 'annual', 'internal_exam', 'six_year', 'hydrostatic'] as const;
export type RecordableService = (typeof RECORDABLE_SERVICES)[number];
export const SERVICES = [...RECORDABLE_SERVICES, 'replace'] as const;
export type Service = (typeof SERVICES)[number];

export const SERVICE_LABELS: Record<Service, string> = {
  monthly: 'Monthly inspection',
  annual: 'Annual maintenance',
  internal_exam: 'Internal examination',
  six_year: 'Six-year maintenance',
  hydrostatic: 'Hydrostatic test',
  replace: 'Replace unit',
};

export const DEFICIENCY_TYPES = [
  'missing',
  'damaged',
  'low_pressure',
  'blocked',
  'past_service_life',
  'seal_or_pin',
  'illegible_label',
  'wrong_location',
  'other',
] as const;
export type DeficiencyType = (typeof DEFICIENCY_TYPES)[number];
export const DEFICIENCY_LABELS: Record<DeficiencyType, string> = {
  missing: 'Missing',
  damaged: 'Damaged',
  low_pressure: 'Low pressure',
  blocked: 'Blocked access',
  past_service_life: 'Past service life',
  seal_or_pin: 'Seal or pin missing',
  illegible_label: 'Label not legible',
  wrong_location: 'Wrong location',
  other: 'Other',
};

export const SEVERITIES = ['low', 'medium', 'high'] as const;
export type Severity = (typeof SEVERITIES)[number];
export const DEFICIENCY_STATUSES = ['open', 'quoted', 'approved', 'fixed'] as const;
export type DeficiencyStatus = (typeof DEFICIENCY_STATUSES)[number];
export const VISIT_STATUSES = ['scheduled', 'in_progress', 'submitted', 'cancelled'] as const;
export type VisitStatus = (typeof VISIT_STATUSES)[number];
export const QUOTE_STATUSES = ['draft', 'sent', 'approved', 'partially_approved', 'declined', 'expired'] as const;
export type QuoteStatus = (typeof QUOTE_STATUSES)[number];
export const PRICE_KINDS = ['part', 'service', 'labor'] as const;
export type PriceKind = (typeof PRICE_KINDS)[number];
export const FREQUENCIES = ['monthly', 'quarterly', 'semiannual', 'annual'] as const;
export type Frequency = (typeof FREQUENCIES)[number];
export const FREQUENCY_MONTHS: Record<Frequency, number> = { monthly: 1, quarterly: 3, semiannual: 6, annual: 12 };
