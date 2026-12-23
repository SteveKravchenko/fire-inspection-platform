import { pino, stdSerializers } from 'pino';
import type { Config } from './config';

export const LOG = Symbol('log');
/** A failed query names its parameters, which can be a password hash, an email or a signature. They stay out of the log. */
export function describeError(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const cut = (text: string | undefined) => text?.replace(/\nparams: [\s\S]*?(?=\n {4}at |$)/, '');
  const { type, message, stack, code, constraint } = stdSerializers.err(error) as Record<string, string>;
  return {
    type,
    code,
    constraint,
    message: cut(message),
    stack: cut(stack),
    ...(error.cause instanceof Error ? { cause: describeError(error.cause) } : {}),
  };
}
/** Structured logs. Requests are logged without bodies, headers or query strings, so no token or password gets in. */
export const createLog = (config: Config) =>
  pino({
    level: config.LOG_LEVEL,
    base: { service: 'api' },
    timestamp: pino.stdTimeFunctions.isoTime,
    serializers: { err: describeError },
  });
