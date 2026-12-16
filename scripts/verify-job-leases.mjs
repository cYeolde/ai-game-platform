import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { claimJob, recordProgress, renewLease } from './dist/apps/worker/src/queue.js';

const schema = 'lease_test_' + randomUUID().replaceAll('-', '');
const admin = new Pool();
const database = new Pool({ options: '-c search_path=' + schema });
const leaseMs = 30_000;
const maxAttempts = 3;

try {
  await admin.query('CREATE SCHEMA ' + schema);
  for (const name of ['001_published_games.sql', '002_auth_and_jobs.sql']) {
    await database.query(await readFile('db/migrations/' + name, 'utf8'));
  }
  const userId = randomUUID();
  const gameId = randomUUID();
  const jobId = randomUUID();
  await database.query("INSERT INTO users (id, email, display_name) VALUES ($1, 'lease-test@example.test', 'Lease test')", [userId]);
  await database.query("INSERT INTO games (id, author_id, slug) VALUES ($1, $2, 'lease-test')", [gameId, userId]);
  await database.query("INSERT INTO generation_jobs (id, user_id, game_id, prompt) VALUES ($1, $2, $3, 'Lease test')",
    [jobId, userId, gameId]);

  async function expireLease(claim) {
    const { rowCount } = await database.query(
      "UPDATE generation_jobs SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE id = $1 AND claim_id = $2",
      [claim.id, claim.claim_id],
    );
    assert.equal(rowCount, 1);
  }

  const take = () => claimJob(database, leaseMs, maxAttempts);
  const claims = (await Promise.all([take(), take()])).filter(Boolean);
  assert.equal(claims.length, 1);
  const [first] = claims;
  assert.equal(first.attempts, 1);
  assert.equal(await renewLease(database, first, leaseMs), true);
  await expireLease(first);
  assert.equal(await renewLease(database, first, leaseMs), false);

  const second = await take();
  assert.equal(second?.attempts, 2);
  assert.notEqual(first.claim_id, second.claim_id);
  const terminalWrite = {
    step: 'planning', type: 'failed', summary: 'Lease test', durationMs: null, errorCode: 'GENERATION_NOT_AVAILABLE',
  };
  assert.equal(await recordProgress(database, first, terminalWrite), false);
  assert.equal(await recordProgress(database, first, { ...terminalWrite, errorCode: undefined }), false);
  assert.equal(await renewLease(database, first, leaseMs), false);

  await expireLease(second);
  const third = await take();
  assert.equal(third?.attempts, 3);
  await expireLease(third);
  assert.equal(await take(), null);
  assert.equal(await recordProgress(database, third, terminalWrite), false);
  assert.equal(await take(), null);

  const { rows: [final] } = await database.query(`
    SELECT status, attempts, error_code, lease_expires_at IS NULL AS lease_cleared, claim_id IS NULL AS claim_cleared
    FROM generation_jobs WHERE id = $1
  `, [jobId]);
  const { rows: events } = await database.query('SELECT attempt, event_type FROM agent_events WHERE job_id = $1 ORDER BY id', [jobId]);
  assert.deepEqual(final, {
    status: 'failed', attempts: 3, error_code: 'WORKER_RETRY_EXHAUSTED', lease_cleared: true, claim_cleared: true,
  });
  assert.deepEqual(events.map((event) => [event.attempt, event.event_type]),
    [[1, 'claimed'], [2, 'reclaimed'], [3, 'reclaimed'], [3, 'failed']]);
  console.log(JSON.stringify({ parallelClaims: claims.length, staleWritesRejected: true, final, events }, null, 2));
} finally {
  await database.end();
  try {
    await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
  } finally {
    await admin.end();
  }
}
