import { Inject, Injectable } from '@nestjs/common';
import { eq, inArray } from 'drizzle-orm';
import { conflict, found, invalid } from '../common/errors';
import { Db, one, type Tx } from '../db/db';
import { file } from '../db/schema';
import { Storage } from './storage';

type FileRow = typeof file.$inferSelect;
const EXTENSION: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'application/pdf': 'pdf' };
const MAGIC: Record<string, number[]> = {
  'image/jpeg': [0xff, 0xd8, 0xff],
  'image/png': [0x89, 0x50, 0x4e, 0x47],
  'application/pdf': [0x25, 0x50, 0x44, 0x46],
};
export const looksLike = (body: Buffer, contentType: string) =>
  (MAGIC[contentType] ?? [NaN]).every((byte, i) => body[i] === byte);

@Injectable()
export class FileService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(Storage) private readonly storage: Storage,
  ) {}

  /**
   * A record can name its photo before the photo arrives, because records and photos sync apart. The placeholder shows
   * as "photo pending" until the upload completes.
   */
  async expect(tx: Tx, companyId: string, ids: string[], kind: FileRow['kind']) {
    if (ids.length === 0) return;
    await tx
      .insert(file)
      .values(ids.map((id) => ({ id, companyId, kind, storageKey: `${companyId}/${kind}/${id}` })))
      .onConflictDoNothing();
    const rows = await tx.select({ id: file.id }).from(file).where(inArray(file.id, ids));
    // Row-level security hides another company's file, so an ID that exists elsewhere comes up short here.
    if (rows.length !== new Set(ids).size) throw conflict('file_id_taken', 'That file ID cannot be used');
  }

  async presign(
    companyId: string,
    input: { fileId: string; kind: 'photo' | 'signature' | 'logo'; contentType: string; sizeBytes: number },
  ) {
    const row = await this.db.tenant(companyId, async (tx) => {
      await this.expect(tx, companyId, [input.fileId], input.kind);
      const current = one(await tx.select().from(file).where(eq(file.id, input.fileId)).for('update'));
      if (current.kind !== input.kind) throw conflict('file_kind', 'This file was registered as something else');
      if (current.status === 'uploaded') return current;
      return one(
        await tx
          .update(file)
          .set({ contentType: input.contentType, sizeBytes: input.sizeBytes })
          .where(eq(file.id, input.fileId))
          .returning(),
      );
    });
    if (row.status === 'uploaded') return { status: 'uploaded' as const };
    return {
      status: 'pending' as const,
      ...(await this.storage.uploadTarget(row.storageKey, input.contentType, input.sizeBytes)),
    };
  }

  /** Checks what was stored before trusting it: the declared size, and that it really is an image. */
  async complete(companyId: string, id: string): Promise<void> {
    const row = found(
      await this.db.tenant(companyId, async (tx) => (await tx.select().from(file).where(eq(file.id, id)))[0]),
      'File',
    );
    if (row.status === 'uploaded') return;
    if ((await this.storage.size(row.storageKey)) !== row.sizeBytes)
      throw conflict('upload_incomplete', 'The file has not been uploaded yet');
    if (!looksLike(await this.storage.get(row.storageKey), row.contentType))
      throw invalid('The file is not a valid image');
    await this.db.tenant(companyId, (tx) =>
      tx.update(file).set({ status: 'uploaded', uploadedAt: new Date() }).where(eq(file.id, id)),
    );
  }

  async save(
    tx: Tx,
    companyId: string,
    kind: 'report' | 'quote',
    body: Buffer,
  ): Promise<{ id: string; storageKey: string }> {
    const id = crypto.randomUUID();
    const storageKey = `${companyId}/${kind}/${id}.${EXTENSION['application/pdf']}`;
    await this.storage.put(storageKey, body, 'application/pdf');
    await tx.insert(file).values({
      id,
      companyId,
      kind,
      storageKey,
      contentType: 'application/pdf',
      sizeBytes: body.length,
      status: 'uploaded',
      uploadedAt: new Date(),
    });
    return { id, storageKey };
  }

  async linkTo(tx: Tx, id: string): Promise<string | null> {
    return (await this.links(tx, [id])).get(id) ?? null;
  }

  /** Signed links for the files that have arrived. Pending ones are left out. */
  async links(tx: Tx, ids: string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = await tx.select().from(file).where(inArray(file.id, ids));
    const ready = rows.filter((row) => row.status === 'uploaded');
    return new Map(
      await Promise.all(
        ready.map(async (row) => [row.id, await this.storage.link(row.storageKey, row.contentType)] as const),
      ),
    );
  }

  /** The files themselves as data URLs, for PDFs, which are rendered without network access. */
  async inline(tx: Tx, ids: string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = (await tx.select().from(file).where(inArray(file.id, ids))).filter((row) => row.status === 'uploaded');
    return new Map(
      await Promise.all(
        rows.map(
          async (row) =>
            [
              row.id,
              `data:${row.contentType};base64,${(await this.storage.get(row.storageKey)).toString('base64')}`,
            ] as const,
        ),
      ),
    );
  }

  read(storageKey: string) {
    return this.storage.get(storageKey);
  }
}
