import { createApp } from './app';
import { loadConfig } from './config';
import { Db } from './db/db';
import { JobWorker } from './jobs/worker';
import { LOG } from './log';
import type { Logger } from 'pino';

const config = loadConfig();
const app = await createApp(config);
const log = app.get<Logger>(LOG);
await app.get(Db).assertIsolated();
if (config.RUN !== 'api') await app.get(JobWorker).start();
if (config.RUN !== 'worker') await app.listen(config.PORT, '0.0.0.0');
else await app.init();
log.info({ run: config.RUN, port: config.RUN === 'worker' ? undefined : config.PORT }, 'started');
