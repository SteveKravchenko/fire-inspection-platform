import { Queue, type Job } from 'bullmq';
import { loadConfig } from '../config';

/**
 * Shows the jobs that used up their retries, such as an email that the provider refused. After the cause is gone:
 *
 *   node dist/jobs.js           list them
 *   node dist/jobs.js retry     try them all again
 *   node dist/jobs.js discard   give up on them
 */
const config = loadConfig();
const queue = new Queue('jobs', { connection: { url: config.REDIS_URL } as never, prefix: config.QUEUE_PREFIX });
const action = process.argv[2] ?? 'list';
if (!['list', 'retry', 'discard'].includes(action)) throw new Error('Use list, retry or discard');
const failed = ((await queue.getFailed(0, 999)) as (Job | undefined)[]).filter((job) => job !== undefined);
for (const job of failed) {
  // Without the data: an email job holds a sign-in link.
  console.warn(`${new Date(job.finishedOn ?? job.timestamp).toISOString()} ${job.name} ${job.id}: ${job.failedReason}`);
  if (action === 'retry') await job.retry();
  if (action === 'discard') await job.remove();
}
console.warn(
  `${failed.length} dead ${failed.length === 1 ? 'job' : 'jobs'}, ${{ list: 'listed', retry: 'started again', discard: 'removed' }[action]}`,
);
await queue.close();
