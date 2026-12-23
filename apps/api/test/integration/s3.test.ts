import { randomUUID } from 'node:crypto';
import { CreateBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { expect, it } from 'vitest';
import { loadConfig } from '../../src/config';
import { S3Storage } from '../../src/files/storage';
import { PIXEL } from './harness';

const endpoint = process.env.S3_TEST_ENDPOINT;

/** Needs an S3-compatible server and AWS credentials in the environment, so it is skipped unless one is given. */
it.skipIf(!endpoint)('S3 links store and return only what was signed', async () => {
  const bucket = `fip-${randomUUID()}`;
  await new S3Client({ region: 'us-east-1', endpoint, forcePathStyle: true }).send(
    new CreateBucketCommand({ Bucket: bucket }),
  );
  const storage = new S3Storage(
    loadConfig({ STORAGE: 's3', S3_BUCKET: bucket, S3_ENDPOINT: endpoint, S3_FORCE_PATH_STYLE: 'true' }),
  );
  const target = await storage.uploadTarget('a/photo', 'image/png', PIXEL.length);
  const put = (body: Uint8Array<ArrayBuffer>, type: string) =>
    fetch(target.url, { method: 'PUT', body, headers: { 'Content-Type': type } });
  expect((await put(new Uint8Array(PIXEL.length + 1), 'image/png')).status).toBe(403);
  expect((await put(new Uint8Array(PIXEL), 'text/html')).status).toBe(403);
  expect(await storage.size('a/photo')).toBeNull();
  expect((await put(new Uint8Array(PIXEL), 'image/png')).status).toBe(200);
  expect(await storage.size('a/photo')).toBe(PIXEL.length);
  expect(await storage.get('a/photo')).toEqual(PIXEL);
  const link = await fetch(await storage.link('a/photo', 'image/png'));
  expect(link.headers.get('content-type')).toBe('image/png');
  expect(Buffer.from(await link.arrayBuffer())).toEqual(PIXEL);
  await storage.put('b/report.pdf', Buffer.from('%PDF-'), 'application/pdf');
  expect((await storage.get('b/report.pdf')).toString()).toBe('%PDF-');
});
