import { setTimeout as delay } from 'node:timers/promises';
import { connectDatabase, connectStorage } from '../../../packages/platform/src/config.js';
import { claimJob, renewLease } from './queue.js';
import { generate } from './generation.js';
import { responsesModel } from './responses.js';
import type { Claim } from './queue.js';

const database = connectDatabase();
const storage = connectStorage();
const model = responsesModel();
const leaseMs = 30_000;
const renewMs = 10_000;
const maxAttempts = 3;
const stop = new AbortController();
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => stop.abort());
database.on('error', () => console.error('Worker lost an idle database connection'));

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
  try {
    await generate(database, storage, model, job, signal);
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
