import { Catch, HttpException, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { Logger } from 'pino';

/** An error the client can act on. Sent as RFC 9457 problem details with a stable code. */
export class Problem extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}
export const notFound = (what: string) => new Problem(404, 'not_found', `${what} not found`);
export const forbidden = (message = 'Your role does not allow this') => new Problem(403, 'forbidden', message);
export const conflict = (code: string, message: string) => new Problem(409, code, message);
export const invalid = (message: string, extra?: Record<string, unknown>) =>
  new Problem(422, 'invalid', message, extra);

/** Unwraps a query result, or answers 404. Another company's record looks exactly like a missing one. */
export function found<T>(row: T | undefined | null, what: string): T {
  if (row === undefined || row === null) throw notFound(what);
  return row;
}

@Catch()
export class ProblemFilter implements ExceptionFilter {
  constructor(private readonly log: Logger) {}

  catch(error: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const req = http.getRequest<Request & { id?: string }>();
    const res = http.getResponse<Response>();
    if (res.headersSent) return;
    let problem: Problem;
    if (error instanceof Problem) problem = error;
    else if (error instanceof HttpException)
      problem = new Problem(error.getStatus(), error.getStatus() === 404 ? 'not_found' : 'http_error', error.message);
    else if ((error as { type?: string }).type === 'entity.too.large')
      problem = new Problem(413, 'too_large', 'The request is too large');
    else if ((error as { type?: string }).type === 'entity.parse.failed')
      problem = new Problem(400, 'bad_json', 'The body is not valid JSON');
    else {
      this.log.error({ err: error, requestId: req.id }, 'request failed');
      problem = new Problem(500, 'internal', 'Something went wrong on our side. Try again.');
    }
    if (problem.status === 429 && typeof problem.extra.retryAfter === 'number')
      res.setHeader('Retry-After', String(problem.extra.retryAfter));
    res
      .status(problem.status)
      .type('application/problem+json')
      .send(
        JSON.stringify({
          type: 'about:blank',
          title: problem.message,
          status: problem.status,
          code: problem.code,
          requestId: req.id,
          ...problem.extra,
        }),
      );
  }
}
