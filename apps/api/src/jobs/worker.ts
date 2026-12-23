import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { Worker } from 'bullmq';
import type { Logger } from 'pino';
import { BillingService } from '../billing/billing.service';
import { CONFIG, type Config } from '../config';
import { LOG } from '../log';
import { ReportService } from '../reports/report.service';
import { Mailer } from './mailer';
import { JobQueue, type Jobs } from './queue';
import { Upkeep } from './upkeep';

@Injectable()
export class JobWorker implements OnApplicationShutdown {
  private worker: Worker | null = null;
  constructor(
    @Inject(CONFIG) private readonly config: Config,
    @Inject(LOG) private readonly log: Logger,
    @Inject(JobQueue) private readonly jobs: JobQueue,
    @Inject(Mailer) private readonly mailer: Mailer,
    @Inject(ReportService) private readonly reports: ReportService,
    @Inject(BillingService) private readonly billing: BillingService,
    @Inject(Upkeep) private readonly upkeep: Upkeep,
  ) {}

  async start(): Promise<void> {
    this.worker = new Worker(
      'jobs',
      async (job) => {
        const started = Date.now();
        await this.handle(job.name as keyof Jobs, job.data, job.id ?? '');
        this.log.info(
          {
            job: job.name,
            id: job.id,
            companyId: (job.data as { companyId?: string }).companyId,
            ms: Date.now() - started,
          },
          'job done',
        );
      },
      {
        connection: { url: this.config.REDIS_URL, maxRetriesPerRequest: null } as never,
        prefix: this.config.QUEUE_PREFIX,
        concurrency: 4,
      },
    );
    this.worker.on('failed', (job, error) => {
      const dead = job !== undefined && job.attemptsMade >= (job.opts.attempts ?? 1);
      // `dead: true` is the line to alert on: the job used up its retries and now waits in the failed set.
      this.log[dead ? 'error' : 'warn'](
        { job: job?.name, id: job?.id, attempt: job?.attemptsMade, dead, err: error },
        dead ? 'job is dead' : 'job failed, will retry',
      );
    });
    this.worker.on('error', (error) => this.log.error({ err: error }, 'worker connection error'));
    await this.jobs.queue.upsertJobScheduler('upkeep', { every: 15 * 60_000 }, { name: 'upkeep', data: {} });
  }

  private async handle(name: keyof Jobs, data: unknown, id: string): Promise<void> {
    if (name === 'mail') await this.mailer.send(data as Jobs['mail'], id);
    else if (name === 'visit-report') {
      const { companyId, visitId } = data as Jobs['visit-report'];
      await this.reports.runAutomatic(companyId, visitId);
    } else if (name === 'stripe-event') await this.billing.process((data as Jobs['stripe-event']).eventId);
    else if (name === 'upkeep') await this.upkeep.run();
  }

  async onApplicationShutdown() {
    await this.worker?.close();
  }
}
