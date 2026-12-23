import type { RecordableService } from './enums';

export interface ChecklistItem {
  key: string;
  label: string;
}

const MONTHLY: ChecklistItem[] = [
  { key: 'location', label: 'In its designated location' },
  { key: 'access', label: 'Visible, with clear access' },
  { key: 'seals', label: 'Seals and tamper indicators intact' },
  { key: 'condition', label: 'No damage, corrosion or leakage' },
  { key: 'gauge', label: 'Gauge in the operable range' },
  { key: 'instructions', label: 'Instructions legible, facing out' },
  { key: 'fullness', label: 'Full by weight or lifting' },
];

/** Default checklists. The monthly list follows NFPA 10, 7.2.2 as listed by the Minnesota State Fire Marshal. */
export const CHECKLISTS: Record<RecordableService, ChecklistItem[]> = {
  monthly: MONTHLY,
  annual: [
    ...MONTHLY,
    { key: 'pull_pin', label: 'Pull pin moves freely and is refitted' },
    { key: 'weight_pressure', label: 'Weight or pressure within limits' },
    { key: 'hose_nozzle', label: 'Hose and nozzle clear and undamaged' },
    { key: 'tamper_seal', label: 'New tamper seal fitted' },
    { key: 'tag_updated', label: 'Tag updated: month, year, person, company' },
  ],
  internal_exam: [
    { key: 'internal_exam', label: 'Internal examination done' },
    { key: 'cartridge', label: 'Cartridge weight within limits' },
    { key: 'agent', label: 'Agent dry and free-flowing' },
    { key: 'tag_updated', label: 'Tag updated: month, year, person, company' },
  ],
  six_year: [
    { key: 'internal_exam', label: 'Emptied and internally examined' },
    { key: 'recharged', label: 'Recharged' },
    { key: 'collar', label: 'Verification-of-service collar fitted' },
    { key: 'label', label: 'Durable label: month, year, person, company' },
  ],
  hydrostatic: [
    { key: 'pressure_test', label: 'Held test pressure' },
    { key: 'marked', label: 'Test date and tester marked on the cylinder' },
    { key: 'recharged', label: 'Recharged and resealed' },
  ],
};

export const checklistLabel = (service: RecordableService, key: string): string =>
  CHECKLISTS[service].find((item) => item.key === key)?.label ?? key;
