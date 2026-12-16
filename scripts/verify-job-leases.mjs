import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { beginUpload, claimJob, commitVersion, readCheckpoint, recordProgress, renewLease, reserveRepair, saveCandidate, savePlan } from './dist/apps/worker/src/queue.js';

const schema = 'lease_test_' + randomUUID().replaceAll('-', '');
const admin = new Pool();
const database = new Pool({ options: '-c search_path=' + schema });
const leaseMs = 30_000;
const maxAttempts = 3;

try {
  await admin.query('CREATE SCHEMA ' + schema);
  for (const name of ['001_published_games.sql', '002_auth_and_jobs.sql', '003_generation_and_publish.sql']) {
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
  const versionJobId = randomUUID();
  const versionGameId = randomUUID();
  await database.query("INSERT INTO games (id, author_id, slug) VALUES ($1, $2, 'generation-lease-test')", [versionGameId, userId]);
  await database.query("INSERT INTO generation_jobs (id, user_id, game_id, prompt) VALUES ($1, $2, $3, 'Generate')",
    [versionJobId, userId, versionGameId]);
  const previous = await take();
  assert.equal(previous?.id, versionJobId);
  const plan = { title: 'Test', description: 'Test', instructions: 'Test', tags: ['test'], themeColor: '#123456' };
  const event = { step: 'validating', type: 'completed', summary: 'Lease test', durationMs: null };
  assert.equal(await savePlan(database, previous, plan, event), true);
  const invalid = { source: 'invalid js', revision: 0, diagnostics: [{ code: 'INVALID_SYNTAX' }], digest: null, validatorVersion: null };
  assert.equal(await saveCandidate(database, previous, invalid, event), true);
  assert.equal(await reserveRepair(database, previous, 1, event), true);
  const orphan = randomUUID();
  assert.equal(await beginUpload(database, previous, orphan), true);
  await expireLease(previous);

  const current = await take();
  assert.equal(current?.id, versionJobId);
  assert.equal(current.attempts, 2);
  const checkpoint = await readCheckpoint(database, current);
  assert.equal(checkpoint.repairs_reserved, 1);
  assert.equal(checkpoint.candidate_revision, 0);
  assert.deepEqual(checkpoint.design, plan);
  assert.equal(await saveCandidate(database, previous, { ...invalid, revision: 1 }, event), false);
  assert.equal(await reserveRepair(database, previous, 2, event), false);
  assert.equal(await reserveRepair(database, current, 2, event), true);
  assert.equal(await reserveRepair(database, current, 3, event), false);
  assert.equal(await saveCandidate(database, current, {
    source: 'valid game source for queue test', revision: 2, diagnostics: null, digest: 'a'.repeat(64), validatorVersion: 1,
  }, event), true);
  const committedVersion = randomUUID();
  const manifest = { gameId: versionGameId, versionId: committedVersion, cover: 'cover.svg' };
  await assert.rejects(commitVersion(database, current, manifest, plan, 10), /upload record/);
  assert.equal(await beginUpload(database, current, committedVersion), true);
  assert.equal(await commitVersion(database, previous, { ...manifest, versionId: orphan }, plan, 10), false);
  assert.equal(await commitVersion(database, current, manifest, plan, 10), true);
  assert.equal(await commitVersion(database, current, manifest, plan, 10), false);
  const { rows: [stored] } = await database.query(`
    SELECT j.result_version_id, j.status, g.published_version_id,
      (SELECT count(*)::int FROM game_versions WHERE source_job_id = j.id) AS versions,
      (SELECT count(*)::int FROM generation_package_attempts WHERE job_id = j.id) AS package_attempts
      FROM generation_jobs j JOIN games g ON g.id = j.game_id WHERE j.id = $1
  `, [versionJobId]);
  assert.deepEqual(stored, {
    result_version_id: committedVersion, status: 'succeeded', published_version_id: null, versions: 1, package_attempts: 2,
  });
  console.log(JSON.stringify({
    parallelClaims: claims.length, staleWritesRejected: true, final, events,
    repairReservationsSurviveReclaim: true, unpublishedAtomicVersion: stored,
  }, null, 2));
} finally {
  await database.end();
  try {
    await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
  } finally {
    await admin.end();
  }
}
