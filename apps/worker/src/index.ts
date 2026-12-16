import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { GetObjectCommand, S3ServiceException } from '@aws-sdk/client-s3';
import { connectDatabase, connectStorage } from '../../../packages/platform/src/config.js';
import { claimJob, recordProgress, renewLease } from './queue.js';
import type { Claim } from './queue.js';

const database = connectDatabase();
const storage = connectStorage();
const leaseMs = 30_000;
const renewMs = 10_000;
const maxAttempts = 3;
const stop = new AbortController();
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => stop.abort());
database.on('error', () => console.error('Worker lost an idle database connection'));

type Asset = { object_key: string; media_type: string; byte_size: number; sha256: string };

async function checkAsset(job: Claim, signal: AbortSignal) {
  if (!job.asset_id) return true;
  const { rows } = await database.query<Asset>(`
    SELECT object_key, media_type, byte_size, sha256 FROM assets WHERE id = $1 AND user_id = $2
  `, [job.asset_id, job.user_id]);
  const asset = rows[0];
  if (!asset) return false;
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
  const object = await storage.client.send(new GetObjectCommand({ Bucket: storage.bucket, Key: asset.object_key }),
    { abortSignal: timeout }).catch((error: unknown) => {
    if (error instanceof S3ServiceException && error.name === 'NoSuchKey') return null;
    throw error;
  });
  if (!object) return false;
  const body = object.Body;
  if (!body || !('destroy' in body)) throw new Error('Asset stream missing');

  const abortRead = () => body.destroy(new Error('Asset read cancelled'));
  timeout.addEventListener('abort', abortRead, { once: true });
  try {
    if (timeout.aborted) throw new Error('Asset read cancelled');
    if (object.ContentType !== asset.media_type || object.ContentLength !== asset.byte_size) return false;
    const hash = createHash('sha256');
    let bytes = 0;
    for await (const chunk of body) {
      bytes += chunk.length;
      if (bytes > asset.byte_size) return false;
      hash.update(chunk);
    }
    return bytes === asset.byte_size && hash.digest('hex') === asset.sha256;
  } finally {
    timeout.removeEventListener('abort', abortRead);
    body.destroy();
  }
}

async function heartbeat(job: Claim, current: AbortController) {
  try {
    while (!current.signal.aborted) {
      await delay(renewMs, undefined, { signal: current.signal });
      if (!await renewLease(database, job, leaseMs)) {
        current.abort();
      }
    }
  } catch {
    if (!current.signal.aborted) {
      console.error('Worker lease renewal failed', { jobId: job.id, attempt: job.attempts });
      current.abort();
    }
  }
}

async function processJob(job: Claim) {
  const current = new AbortController();
  const signal = AbortSignal.any([stop.signal, current.signal]);
  const renewal = heartbeat(job, current);
  console.info('Worker claimed job', { jobId: job.id, attempt: job.attempts });
  const started = performance.now();
  try {
    let assetReadable: boolean;
    try {
      assetReadable = await checkAsset(job, signal);
    } catch {
      if (!signal.aborted) {
        console.warn('Worker input check interrupted, lease will expire', { jobId: job.id, attempt: job.attempts });
      }
      return;
    }
    if (signal.aborted) return;
    const durationMs = Math.round(performance.now() - started);
    if (!assetReadable) {
      await recordProgress(database, job, {
        step: 'checking_input', type: 'failed', summary: '无法读取素材或素材校验失败。',
        durationMs, errorCode: 'ASSET_UNAVAILABLE',
      });
      return;
    }
    const recorded = await recordProgress(database, job, {
      step: 'checking_input', type: 'completed',
      summary: job.asset_id ? '已从对象存储读取图片并核对校验摘要。' : '已确认任务无需附图。',
      durationMs,
    });
    if (!recorded || signal.aborted) return;
    await recordProgress(database, job, {
      step: 'planning', type: 'unavailable', summary: '输入检查已完成，生成阶段将在 P3 开放。',
      durationMs: null, errorCode: 'GENERATION_NOT_AVAILABLE',
    });
  } finally {
    current.abort();
    await renewal;
  }
}

try {
  while (!stop.signal.aborted) {
    try {
      const job = await claimJob(database, leaseMs, maxAttempts);
      if (job) await processJob(job);
      else await delay(500, undefined, { signal: stop.signal });
    } catch {
      if (!stop.signal.aborted) {
        console.error('Worker iteration failed');
        await delay(1000, undefined, { signal: stop.signal }).catch(() => undefined);
      }
    }
  }
} finally {
  storage.client.destroy();
  await database.end();
}
