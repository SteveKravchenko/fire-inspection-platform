import type { Tx } from '../db/db';
import { auditLog } from '../db/schema';

export interface Actor {
  companyId: string;
  id: string | null;
  name: string;
  ip?: string;
}
export const systemActor = (companyId: string): Actor => ({ companyId, id: null, name: 'System' });

/** Written in the same transaction as the change, so there is never a change without its entry. */
export async function audit(
  tx: Tx,
  actor: Actor,
  action: string,
  entity: { type: string; id?: string | null; before?: unknown; after?: unknown },
): Promise<void> {
  await tx.insert(auditLog).values({
    companyId: actor.companyId,
    actorId: actor.id,
    actorName: actor.name,
    action,
    entityType: entity.type,
    entityId: entity.id ?? null,
    before: entity.before ?? null,
    after: entity.after ?? null,
    ip: actor.ip ?? '',
  });
}

/** Only the fields that changed, for the before and after columns. */
export function diff<T extends object>(before: T, after: Partial<T>): { before: Partial<T>; after: Partial<T> } | null {
  const keys = (Object.keys(after) as (keyof T)[]).filter(
    (key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]),
  );
  if (keys.length === 0) return null;
  const pick = (source: Partial<T>) => Object.fromEntries(keys.map((key) => [key, source[key]])) as Partial<T>;
  return { before: pick(before), after: pick(after) };
}
