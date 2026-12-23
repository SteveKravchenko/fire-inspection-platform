import { dueStatus, RECORDABLE_SERVICES, type RecordableService } from '@fip/core';
import type { LocalStore, UnitState } from '@fip/sync-client';

/** In service and something is due, overdue or cannot be worked out. */
export const needsWork = (unit: UnitState) => unit.status === 'in_service' && unit.dueStatus !== 'current';

/** What a technician can do at this unit now, most urgent first. Replacing a unit is a swap, not a service. */
export const dueServices = (unit: UnitState, today: string): RecordableService[] =>
  unit.due
    .filter((due) => dueStatus(due, today) !== 'current')
    .sort((a, b) => (a.dueOn ?? '9999').localeCompare(b.dueOn ?? '9999'))
    .map((due) => due.service)
    .filter((service): service is RecordableService => (RECORDABLE_SERVICES as readonly string[]).includes(service));

/** One inspection covers the services it includes, so the most thorough one that is due is the one to do. */
export const mainService = (unit: UnitState, today: string): RecordableService => {
  const due = dueServices(unit, today);
  return due.includes('annual') ? 'annual' : (due[0] ?? 'monthly');
};

export async function siteWork(store: LocalStore, siteId: string) {
  const units = await store.units(siteId);
  return {
    units,
    due: units.filter(needsWork).length,
    missing: units.filter((unit) => unit.status === 'missing').length,
  };
}
