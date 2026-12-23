import { z } from 'zod';

const secret = z.string().min(32, 'Use at least 32 characters');
const flag = z.enum(['true', 'false']).transform((v) => v === 'true');

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().default(4000),
    /** Which parts this process runs. Split them when the PDF and email work needs its own machine. */
    RUN: z.enum(['all', 'api', 'worker']).default('all'),
    DATABASE_URL: z.string().default('postgres://fip_app:fip_app@127.0.0.1:5432/fip'),
    REDIS_URL: z.string().default('redis://127.0.0.1:6379'),
    QUEUE_PREFIX: z.string().default('fip'),
    JWT_SECRET: secret.default('development-only-jwt-secret-change-me-now'),
    /** Encrypts TOTP secrets and signs local file links. */
    ENCRYPTION_KEY: secret.default('development-only-encryption-key-change-me'),
    /** Public address of the web app. The API is served under the same address at /api. */
    WEB_URL: z.url().default('http://localhost:3000'),
    /** Address phones and browsers use for files kept on local disk. The web app passes /api on to the API. */
    API_URL: z.url().default('http://localhost:3000'),
    /** Reverse proxies in front of the API. Decides which client IP is trusted. */
    TRUST_PROXY: z.coerce.number().int().min(0).default(1),
    /** Browser origins, besides WEB_URL, that may call the API with a bearer token. */
    CORS_ORIGINS: z.string().default(''),
    SMTP_URL: z.string().default('smtp://127.0.0.1:1025'),
    MAIL_FROM: z.string().default('TagRound <no-reply@taground.example>'),
    STORAGE: z.enum(['local', 's3']).default('local'),
    STORAGE_DIR: z.string().default('.data/files'),
    S3_BUCKET: z.string().default(''),
    S3_REGION: z.string().default('us-east-1'),
    S3_ENDPOINT: z.string().optional(),
    S3_FORCE_PATH_STYLE: flag.default(false),
    CHROMIUM_PATH: z.string().optional(),
    STRIPE_SECRET_KEY: z.string().optional(),
    STRIPE_WEBHOOK_SECRET: z.string().optional(),
    /** JSON: {"solo":{"month":"price_1","year":"price_2"},"team":{...},"pro":{...}} */
    STRIPE_PRICES: z.string().default('{}'),
    RATE_LIMIT_PER_MINUTE: z.coerce.number().int().default(600),
    LOG_LEVEL: z.string().default('info'),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== 'production') return;
    for (const key of ['JWT_SECRET', 'ENCRYPTION_KEY'] as const)
      if (env[key].startsWith('development-only'))
        ctx.addIssue({ code: 'custom', path: [key], message: 'Set a real secret in production' });
    if (!env.WEB_URL.startsWith('https://') && !/^http:\/\/(localhost|127\.0\.0\.1)/.test(env.WEB_URL))
      ctx.addIssue({ code: 'custom', path: ['WEB_URL'], message: 'Use https in production' });
    if (env.STORAGE === 's3' && !env.S3_BUCKET)
      ctx.addIssue({ code: 'custom', path: ['S3_BUCKET'], message: 'Required' });
  });

export type Config = z.infer<typeof schema>;
export const CONFIG = Symbol('config');

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const given = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ''));
  const result = schema.safeParse(given);
  if (!result.success) throw new Error(`Invalid configuration:\n${z.prettifyError(result.error)}`);
  return result.data;
}
