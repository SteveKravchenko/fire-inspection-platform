import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Request } from 'express';
import type { Db, Tx } from '../db/db';
import { idempotencyKey } from '../db/schema';
import { Problem } from './errors';

export function idempotencyKeyOf(req: Request): string {
  const key = req.headers['idempotency-key'];
  if (typeof key !== 'string' || key.length < 8 || key.length > 100)
    throw new Problem(400, 'idempotency_key_required', 'Send an Idempotency-Key header of 8 to 100 characters');
  return key;
}

/**
 * Runs the work once per key. The key row is inserted first, so a second request with the same key waits for the first
 * one's transaction and then gets its answer instead of doing the work again.
 */
export async function once<T>(
  tx: Tx,
  companyId: string,
  scope: string,
  key: string,
  work: () => Promise<T>,
): Promise<T> {
  const where = and(
    eq(idempotencyKey.companyId, companyId),
    eq(idempotencyKey.scope, scope),
    eq(idempotencyKey.key, key),
  );
  const claimed = await tx
    .insert(idempotencyKey)
    .values({ companyId, scope, key })
    .onConflictDoNothing()
    .returning({ key: idempotencyKey.key });
  if (claimed.length === 0) {
    const [previous] = await tx.select({ response: idempotencyKey.response }).from(idempotencyKey).where(where);
    return previous?.response as T;
  }
  const response = await work();
  await tx
    .update(idempotencyKey)
    .set({ response: response ?? {} })
    .where(where);
  return response;
}

const STALE_MINUTES = 5;

/**
 * The same promise for work that is too slow for one transaction, such as making a PDF and sending it. The key is
 * claimed first and no connection is held while the work runs.
 */
export async function onceSlow<T extends object>(
  db: Db,
  companyId: string,
  scope: string,
  key: string,
  work: () => Promise<T>,
): Promise<T> {
  const where = and(
    eq(idempotencyKey.companyId, companyId),
    eq(idempotencyKey.scope, scope),
    eq(idempotencyKey.key, key),
  );
  const previous = await db.tenant(companyId, async (tx) => {
    // A claim left behind by a crashed process can be taken over.
    await tx
      .delete(idempotencyKey)
      .where(
        and(
          where,
          isNull(idempotencyKey.response),
          sql`${idempotencyKey.createdAt} < now() - make_interval(mins => ${STALE_MINUTES})`,
        ),
      );
    const claimed = await tx
      .insert(idempotencyKey)
      .values({ companyId, scope, key })
      .onConflictDoNothing()
      .returning({ key: idempotencyKey.key });
    if (claimed.length) return null;
    const [row] = await tx.select({ response: idempotencyKey.response }).from(idempotencyKey).where(where);
    if (!row?.response) throw new Problem(409, 'in_progress', 'This request is already being worked on');
    return row.response as T;
  });
  if (previous) return previous;
  try {
    const response = await work();
    await db.tenant(companyId, (tx) => tx.update(idempotencyKey).set({ response }).where(where));
    return response;
  } catch (error) {
    await db.tenant(companyId, (tx) => tx.delete(idempotencyKey).where(where));
    throw error;
  }
}
