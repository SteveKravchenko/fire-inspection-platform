import { and, asc, desc, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import { invalid } from './errors';

export const pageQuery = z.object({
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

/** Keyset pagination: stable while rows are being added, and as fast on page 100 as on page 1. */
export function keyset(
  sortColumn: AnyPgColumn,
  idColumn: AnyPgColumn,
  direction: 'asc' | 'desc',
  query: { cursor?: string; limit: number },
) {
  let where: SQL | undefined;
  if (query.cursor) {
    let value: unknown, id: unknown;
    try {
      [value, id] = JSON.parse(Buffer.from(query.cursor, 'base64url').toString()) as unknown[];
    } catch {
      throw invalid('Invalid cursor');
    }
    if (typeof value !== 'string' || !z.uuid().safeParse(id).success) throw invalid('Invalid cursor');
    const type = sql.raw(sortColumn.getSQLType());
    where =
      direction === 'asc'
        ? sql`(${sortColumn}, ${idColumn}) > (${value}::${type}, ${id as string}::uuid)`
        : sql`(${sortColumn}, ${idColumn}) < (${value}::${type}, ${id as string}::uuid)`;
  }
  const order = direction === 'asc' ? asc : desc;
  return {
    where,
    orderBy: [order(sortColumn), order(idColumn)],
    /** One extra row tells whether there is a next page. */
    limit: query.limit + 1,
    /** Select this next to the row, so timestamps keep their full precision. */
    sortKey: sql<string>`${sortColumn}::text`,
    page<R extends { sortKey: string }>(rows: R[], idOf: (row: R) => string): Page<Omit<R, 'sortKey'>> {
      const items = rows.slice(0, query.limit);
      const last = items.at(-1);
      return {
        items: items.map(({ sortKey: _sortKey, ...row }) => row),
        nextCursor:
          rows.length > query.limit && last
            ? Buffer.from(JSON.stringify([last.sortKey, idOf(last)])).toString('base64url')
            : null,
      };
    },
  };
}
export const all = (...conditions: (SQL | undefined)[]) => and(...conditions);
export const contains = (column: AnyPgColumn, text: string) =>
  sql`${column} ilike ${`%${text.replace(/[\\%_]/g, '\\$&')}%`}`;
