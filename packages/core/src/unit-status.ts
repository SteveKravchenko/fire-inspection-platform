export const UNIT_EVENT_KINDS = [
  'installed',
  'inspected',
  'moved',
  'details_changed',
  'tag_assigned',
  'marked_missing',
  'found',
  'taken_out',
  'put_in_service',
  'removed',
  'deficiency_recorded',
  'deficiency_fixed',
  'corrected',
] as const;
export type UnitEventKind = (typeof UNIT_EVENT_KINDS)[number];
export const UNIT_STATUSES = ['in_service', 'missing', 'out_of_service', 'removed'] as const;
export type UnitStatus = (typeof UNIT_STATUSES)[number];
export const UNIT_STATUS_LABELS: Record<UnitStatus, string> = {
  in_service: 'In service',
  missing: 'Missing',
  out_of_service: 'Out of service',
  removed: 'Removed',
};

export interface UnitEvent {
  kind: UnitEventKind;
  occurredAt: string;
}

/**
 * A unit's status is never edited. It is worked out from the unit's events in the order the work happened on site,
 * not the order the events reached the server. A physical inspection means the unit was there, so it ends "missing".
 */
export function deriveUnitStatus(events: UnitEvent[]): UnitStatus {
  const ordered = events
    .map((event, index) => ({ ...event, index, at: Date.parse(event.occurredAt) }))
    .sort((a, b) => a.at - b.at || a.index - b.index);
  let status: UnitStatus = 'in_service';
  for (const { kind } of ordered) {
    if (status === 'removed') break;
    if (kind === 'removed') status = 'removed';
    else if (kind === 'taken_out') status = 'out_of_service';
    else if (kind === 'marked_missing') status = 'missing';
    else if (kind === 'installed' || kind === 'put_in_service' || kind === 'found') status = 'in_service';
    else if (kind === 'inspected' && status === 'missing') status = 'in_service';
  }
  return status;
}
