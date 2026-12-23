import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { CONFIG, type Config } from '../config';

export interface Mail {
  to: string[];
  subject: string;
  /** Paragraphs of plain text. The template escapes them. */
  lines: string[];
  action?: { label: string; url: string };
  footer?: string;
  attachments?: { filename: string; storageKey: string }[];
}
export interface Jobs {
  mail: Mail;
  'visit-report': { companyId: string; visitId: string };
  'stripe-event': { eventId: string };
  upkeep: Record<string, never>;
}

@Injectable()
export class JobQueue implements OnApplicationShutdown {
  readonly queue: Queue;
  constructor(
    @Inject(CONFIG) config: Config,
    @Inject(Redis) private readonly redis: Redis,
  ) {
    this.queue = new Queue('jobs', {
      connection: { url: config.REDIS_URL, maxRetriesPerRequest: null } as never,
      prefix: config.QUEUE_PREFIX,
      defaultJobOptions: {
        attempts: 6,
        backoff: { type: 'exponential', delay: 5000 },
        // Finished mail jobs hold sign-in links, so they are not kept. Failed jobs stay for the dead-letter alert.
        removeOnComplete: true,
        removeOnFail: { age: 14 * 86_400 },
      },
    });
    this.queue.on('error', () => undefined);
  }
  async add<N extends keyof Jobs>(
    name: N,
    data: Jobs[N],
    options: { id?: string; delay?: number } = {},
  ): Promise<void> {
    await this.queue.add(name, data, { jobId: options.id, delay: options.delay });
  }
  mail(mail: Mail) {
    return mail.to.length ? this.add('mail', mail) : Promise.resolve();
  }
  /** Whether background work gets done: no job waits for long, and none used up its retries. */
  async state() {
    const [dead, [oldest]] = await Promise.all([
      this.queue.getFailedCount(),
      this.queue.getJobs(['waiting'], 0, 0, true),
    ]);
    const waitedSeconds = oldest ? Math.round((Date.now() - oldest.timestamp - (oldest.delay ?? 0)) / 1000) : 0;
    return { dead, waitedSeconds };
  }
  async onApplicationShutdown() {
    await this.queue.close();
    this.redis.disconnect();
  }
}
