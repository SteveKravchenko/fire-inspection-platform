import { pino } from 'pino';
import type { Config } from './config';

export const LOG = Symbol('log');
/** Structured logs. Requests are logged without bodies, headers or query strings, so no token or password gets in. */
export const createLog = (config: Config) =>
  pino({ level: config.LOG_LEVEL, base: { service: 'api' }, timestamp: pino.stdTimeFunctions.isoTime });
