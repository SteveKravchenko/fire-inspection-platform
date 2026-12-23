import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Config } from '../config';
import { safeEqual, sign } from '../common/crypto';

export const LINK_SECONDS = 15 * 60;
export interface UploadTarget {
  url: string;
  headers: Record<string, string>;
}

/** Private file storage. Clients only ever get signed links that expire after 15 minutes. */
export abstract class Storage {
  abstract uploadTarget(key: string, contentType: string, sizeBytes: number): Promise<UploadTarget>;
  abstract link(key: string, contentType: string): Promise<string>;
  abstract put(key: string, body: Buffer, contentType: string): Promise<void>;
  abstract get(key: string): Promise<Buffer>;
  abstract size(key: string): Promise<number | null>;
}

export class S3Storage extends Storage {
  private readonly s3: S3Client;
  constructor(private readonly config: Config) {
    super();
    this.s3 = new S3Client({
      region: config.S3_REGION,
      endpoint: config.S3_ENDPOINT,
      forcePathStyle: config.S3_FORCE_PATH_STYLE,
      requestChecksumCalculation: 'WHEN_REQUIRED',
    });
  }
  async uploadTarget(key: string, contentType: string, sizeBytes: number) {
    const command = new PutObjectCommand({
      Bucket: this.config.S3_BUCKET,
      Key: key,
      ContentType: contentType,
      ContentLength: sizeBytes,
    });
    // Signing the type and the length means the link cannot be used to store anything else.
    const url = await getSignedUrl(this.s3, command, {
      expiresIn: LINK_SECONDS,
      signableHeaders: new Set(['content-type', 'content-length', 'host']),
    });
    return { url, headers: { 'Content-Type': contentType } };
  }
  link(key: string, contentType: string) {
    return getSignedUrl(
      this.s3,
      new GetObjectCommand({ Bucket: this.config.S3_BUCKET, Key: key, ResponseContentType: contentType }),
      { expiresIn: LINK_SECONDS },
    );
  }
  async put(key: string, body: Buffer, contentType: string) {
    await this.s3.send(
      new PutObjectCommand({ Bucket: this.config.S3_BUCKET, Key: key, Body: body, ContentType: contentType }),
    );
  }
  async get(key: string) {
    const result = await this.s3.send(new GetObjectCommand({ Bucket: this.config.S3_BUCKET, Key: key }));
    return Buffer.from(await result.Body!.transformToByteArray());
  }
  async size(key: string) {
    try {
      return (
        (await this.s3.send(new HeadObjectCommand({ Bucket: this.config.S3_BUCKET, Key: key }))).ContentLength ?? null
      );
    } catch (error) {
      if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) return null;
      throw error;
    }
  }
}

/** Files on this machine's disk, for development and single-server installs. Links are signed like S3's. */
export class LocalStorage extends Storage {
  private readonly root: string;
  constructor(private readonly config: Config) {
    super();
    this.root = resolve(config.STORAGE_DIR);
  }
  private path(key: string) {
    const path = resolve(this.root, key);
    if (!path.startsWith(this.root + sep)) throw new Error('Path outside storage');
    return path;
  }
  private signed(method: 'PUT' | 'GET', key: string, contentType: string, sizeBytes: number) {
    const expires = Math.floor(Date.now() / 1000) + LINK_SECONDS;
    const query = new URLSearchParams({ key, type: contentType, size: String(sizeBytes), expires: String(expires) });
    query.set('sig', sign(this.config.ENCRYPTION_KEY, [method, key, contentType, sizeBytes, expires].join('\n')));
    return `${this.config.API_URL}/api/v1/blobs?${query}`;
  }
  verify(method: 'PUT' | 'GET', query: Record<string, unknown>): { key: string; type: string; size: number } | null {
    const { key, type, size, expires, sig } = query;
    if ([key, type, size, expires, sig].some((value) => typeof value !== 'string')) return null;
    if (Number(expires) < Date.now() / 1000) return null;
    const expected = sign(this.config.ENCRYPTION_KEY, [method, key, type, size, expires].join('\n'));
    return safeEqual(expected, sig as string) ? { key: key as string, type: type as string, size: Number(size) } : null;
  }
  uploadTarget(key: string, contentType: string, sizeBytes: number) {
    return Promise.resolve({
      url: this.signed('PUT', key, contentType, sizeBytes),
      headers: { 'Content-Type': contentType },
    });
  }
  link(key: string, contentType: string) {
    return Promise.resolve(this.signed('GET', key, contentType, 0));
  }
  async put(key: string, body: Buffer) {
    const path = this.path(key);
    await mkdir(dirname(path), { recursive: true });
    const temporary = `${path}.${randomUUID()}.part`;
    await writeFile(temporary, body);
    await rename(temporary, path);
  }
  get(key: string) {
    return readFile(this.path(key));
  }
  async size(key: string) {
    return stat(this.path(key)).then(
      (info) => info.size,
      () => null,
    );
  }
}

export const createStorage = (config: Config): Storage =>
  config.STORAGE === 's3' ? new S3Storage(config) : new LocalStorage(config);
