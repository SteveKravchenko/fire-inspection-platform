import type { Role } from './enums';

export const PERMISSIONS = {
  manage_billing: ['owner'],
  manage_company: ['owner', 'office'],
  manage_team: ['owner', 'office'],
  manage_register: ['owner', 'office'],
  add_equipment: ['owner', 'office', 'technician'],
  manage_rules: ['owner', 'office'],
  schedule: ['owner', 'office'],
  inspect: ['owner', 'office', 'technician'],
  correct_inspection: ['owner', 'office'],
  send_quotes: ['owner', 'office'],
  draft_quotes: ['owner', 'office', 'technician'],
  view_all_records: ['owner', 'office'],
  view_audit: ['owner', 'office'],
} as const satisfies Record<string, readonly Role[]>;
export type Permission = keyof typeof PERMISSIONS;

export const can = (role: Role, permission: Permission): boolean =>
  (PERMISSIONS[permission] as readonly Role[]).includes(role);

/** Office staff manage the team but cannot create, change or remove an owner. */
export const canManageRole = (actor: Role, target: Role): boolean =>
  actor === 'owner' || (actor === 'office' && target !== 'owner');

/** Owner and Office accounts reach every customer's data, so a second factor is required for them. */
export const requiresTotp = (role: Role): boolean => role !== 'technician';
