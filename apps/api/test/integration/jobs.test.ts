import { afterAll, beforeAll, expect, it } from 'vitest';
import { Mailer } from '../../src/jobs/mailer';
import { JobQueue } from '../../src/jobs/queue';
import { JobWorker } from '../../src/jobs/worker';
import { Api, until } from './harness';

let api: Api;
beforeAll(async () => {
  api = await Api.start();
});
afterAll(() => api.stop());
const health = async () => (await api.client()('GET', '/health/jobs')) as { status: number; body: { code?: string } };

it('tells the monitor about a job that used up its retries, until it is done', async () => {
  expect((await health()).status).toBe(200);
  const mailer = api.app.get(Mailer);
  const works = mailer.send;
  mailer.send = () => Promise.reject(new Error('The email provider said no'));
  const { queue } = api.app.get(JobQueue);
  await queue.add('mail', { to: ['a@example.com'], subject: 'Hello', lines: [] }, { jobId: 'refused', attempts: 1 });
  await until(async () => (await queue.getJob('refused'))?.finishedOn, 15_000, 'the job to fail');
  expect(await health()).toMatchObject({ status: 503, body: { code: 'dead_jobs' } });

  mailer.send = works;
  await (await queue.getJob('refused'))!.retry();
  await until(() => api.outbox.find((mail) => mail.subject === 'Hello'), 15_000, 'the email');
  expect((await health()).status).toBe(200);
});

it('tells the monitor when nobody does the work', async () => {
  await api.app.get(JobWorker).onApplicationShutdown();
  const { queue } = api.app.get(JobQueue);
  const mail = { to: ['b@example.com'], subject: 'Late', lines: [] };
  await queue.add('mail', mail);
  expect((await health()).status).toBe(200);
  // The queue hands out the oldest job first. This one has waited for ten minutes.
  await queue.obliterate();
  await queue.add('mail', mail, { timestamp: Date.now() - 600_000 });
  expect(await health()).toMatchObject({ status: 503, body: { code: 'backlog' } });
});
