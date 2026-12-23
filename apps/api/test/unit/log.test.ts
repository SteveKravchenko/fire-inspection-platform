import { DrizzleQueryError } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { describeError } from '../../src/log';

it('keeps the values of a failed query out of the log', () => {
  const cause = Object.assign(new Error('duplicate key value'), {
    code: '23505',
    constraint: 'app_user_email',
    detail: 'Key (email)=(mia@example.com)',
  });
  const text = JSON.stringify(
    describeError(
      new DrizzleQueryError('insert into "app_user" values ($1, $2)', ['mia@example.com', 'secret\nhash'], cause),
    ),
  );
  expect(text).toContain('insert into');
  expect(text).toContain('app_user_email');
  expect(text).toContain('log.test.ts');
  expect(text).not.toMatch(/mia@example|secret|hash/);
});
