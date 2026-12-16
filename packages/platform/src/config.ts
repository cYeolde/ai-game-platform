import { z } from 'zod';
import { S3Client } from '@aws-sdk/client-s3';
import { Pool } from 'pg';

const origin = z.string().transform((value, ctx) => {
  const url = URL.parse(value);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.origin !== value) {
    ctx.addIssue({ code: 'custom', message: 'Expected a canonical HTTP(S) origin' });
    return z.NEVER;
  }
  return url;
});

export function getOrigins() {
  const { WEB_ORIGIN: web, RUNTIME_ORIGIN: runtime } = z.object({
    WEB_ORIGIN: origin.prefault('http://localhost:5173'),
    RUNTIME_ORIGIN: origin.prefault('http://127.0.0.1:8081'),
  }).parse(process.env);
  if (web.hostname === runtime.hostname) throw new Error('Web and Runtime require distinct hostnames');
  return { web: web.origin, runtime: runtime.origin };
}

export function connectDatabase() {
  return new Pool({ connectionTimeoutMillis: 5_000 });
}

export function connectStorage() {
  const config = z.object({
    S3_ENDPOINT: z.url({ protocol: /^https?$/ }),
    S3_REGION: z.string().min(1),
    S3_ACCESS_KEY_ID: z.string().min(1),
    S3_SECRET_ACCESS_KEY: z.string().min(1),
    S3_BUCKET: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/),
    S3_FORCE_PATH_STYLE: z.enum(['true', 'false']).default('true'),
  }).safeParse(process.env);
  if (!config.success) {
    throw new Error(`Invalid storage configuration: ${config.error.issues.map(({ path }) => path.join('.')).join(', ')}`);
  }
  const env = config.data;
  const client = new S3Client({
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION,
    forcePathStyle: env.S3_FORCE_PATH_STYLE === 'true',
    credentials: {
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    },
  });
  return { client, bucket: env.S3_BUCKET };
}
