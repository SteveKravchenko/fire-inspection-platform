import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Controller, Get, Inject, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ApiTags, DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { APP_NAME } from '@fip/core';
import type { NextFunction, Response } from 'express';
import helmet from 'helmet';
import { Redis } from 'ioredis';
import type { Logger } from 'pino';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { BillingController } from './billing/billing.controller';
import { BillingService } from './billing/billing.service';
import { AccessGuard, Public, RateLimit, Tokens, type AppRequest } from './common/auth';
import { Problem, ProblemFilter } from './common/errors';
import { CompanyController } from './company/company.controller';
import { CONFIG, type Config } from './config';
import { Db } from './db/db';
import { FileController } from './files/file.controller';
import { FileService } from './files/file.service';
import { createStorage, Storage } from './files/storage';
import { Mailer } from './jobs/mailer';
import { JobQueue } from './jobs/queue';
import { Upkeep } from './jobs/upkeep';
import { JobWorker } from './jobs/worker';
import { createLog, LOG } from './log';
import { PortalController } from './portal/portal.controller';
import { QuoteController } from './quotes/quote.controller';
import { QuoteService } from './quotes/quote.service';
import { RegisterController } from './register/register.controller';
import { PdfRenderer } from './reports/pdf';
import { ReportService } from './reports/report.service';
import { ScheduleController } from './schedule/schedule.controller';
import { SyncController } from './sync/sync.controller';
import { SyncService } from './sync/sync.service';

@ApiTags('Health')
@Controller('health')
class HealthController {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(Redis) private readonly redis: Redis,
    @Inject(JobQueue) private readonly jobs: JobQueue,
  ) {}
  @Public()
  @Get()
  async check() {
    try {
      await Promise.all([this.db.pool.query('select 1'), this.redis.ping()]);
    } catch {
      throw new Problem(503, 'unhealthy', 'The database or the queue is not reachable');
    }
    return { status: 'ok' };
  }
  /** For the uptime monitor: tells that the worker stopped or that a report or email could not be sent. */
  @Public()
  @Get('jobs')
  async background() {
    const state = await this.jobs.state();
    if (state.dead > 0)
      throw new Problem(503, 'dead_jobs', `Background jobs that used up their retries: ${state.dead}`);
    if (state.waitedSeconds > 300)
      throw new Problem(503, 'backlog', `A background job has waited for ${state.waitedSeconds} seconds`);
    return { status: 'ok' };
  }
}

export async function createApp(config: Config): Promise<NestExpressApplication> {
  const log: Logger = createLog(config);
  @Module({
    controllers: [
      HealthController,
      AuthController,
      CompanyController,
      RegisterController,
      ScheduleController,
      SyncController,
      FileController,
      QuoteController,
      PortalController,
      BillingController,
    ],
    providers: [
      { provide: CONFIG, useValue: config },
      { provide: LOG, useValue: log },
      {
        provide: Redis,
        useFactory: () =>
          new Redis(config.REDIS_URL, { maxRetriesPerRequest: 2, keyPrefix: `${config.QUEUE_PREFIX}:` }),
      },
      { provide: Storage, useFactory: () => createStorage(config) },
      { provide: APP_GUARD, useClass: AccessGuard },
      Db,
      Tokens,
      RateLimit,
      JobQueue,
      JobWorker,
      Mailer,
      Upkeep,
      AuthService,
      BillingService,
      FileService,
      PdfRenderer,
      ReportService,
      QuoteService,
      SyncService,
    ],
  })
  class AppModule {}

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
    logger: ['error', 'warn'],
    abortOnError: false,
  });
  app.set('trust proxy', config.TRUST_PROXY);
  app.disable('x-powered-by');
  // The importer takes files of up to 5 MB and a push of 200 operations stays far below that.
  app.useBodyParser('json', { limit: '6mb' });
  app.use(
    helmet({
      contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
      crossOriginResourcePolicy: { policy: 'same-site' },
    }),
  );
  app.use((req: AppRequest, res: Response, next: NextFunction) => {
    req.id = randomUUID();
    res.setHeader('X-Request-Id', req.id);
    res.setHeader('Cache-Control', 'no-store');
    const started = performance.now();
    res.on('finish', () => {
      if (req.path.startsWith('/api/v1/health')) return;
      log.info(
        {
          requestId: req.id,
          companyId: req.auth?.companyId,
          method: req.method,
          path: req.path.replace(/(quote-links\/)[^/]+/, '$1…'),
          status: res.statusCode,
          ms: Math.round(performance.now() - started),
        },
        'request',
      );
    });
    next();
  });
  // Browsers use the same origin as the web app. Other origins may only send bearer tokens, never cookies.
  const origins = config.CORS_ORIGINS.split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  if (origins.length) app.enableCors({ origin: origins, credentials: false, maxAge: 600 });
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new ProblemFilter(log));
  app.enableShutdownHooks();
  return app;
}

export function openApi(app: NestExpressApplication) {
  return SwaggerModule.createDocument(
    app,
    new DocumentBuilder().setTitle(`${APP_NAME} API`).setVersion('1.0').addBearerAuth().addCookieAuth('fip_at').build(),
  );
}
