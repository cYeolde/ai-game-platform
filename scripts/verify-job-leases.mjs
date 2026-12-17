import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { Pool } from 'pg';
import { beginUpload, claimJob, commitVersion, readCheckpoint, recordProgress, renewLease, reserveRepair, saveCandidate, savePlan, writeGraphCheckpoint } from './dist/apps/worker/src/queue.js';
import { requestSmoke } from './dist/apps/worker/src/smoke-client.js';
import { smokeVersion } from './dist/apps/worker/src/smoke-runner.js';
import { generate } from './dist/apps/worker/src/generation.js';
import { responsesModel } from './dist/apps/worker/src/responses.js';
import { validateGame, validatorVersion } from './dist/apps/worker/src/validator.js';
import { sha256 } from './dist/apps/worker/src/storage.js';
import { connectStorage } from './dist/packages/platform/src/config.js';

const schema = 'lease_test_' + randomUUID().replaceAll('-', '');
const admin = new Pool();
const database = new Pool({ options: '-c search_path=' + schema });
const leaseMs = 30_000;
const maxAttempts = 3;

try {
  await admin.query('CREATE SCHEMA ' + schema);
  const migrations = (await readdir('db/migrations')).filter((file) => /^\d+_.+\.sql$/.test(file)).sort();
  for (const name of migrations.filter((name) => name < '009')) {
    await database.query(await readFile('db/migrations/' + name, 'utf8'));
  }
  const userId = randomUUID();
  const gameId = randomUUID();
  const jobId = randomUUID();
  await database.query("INSERT INTO users (id, email, display_name) VALUES ($1, 'lease-test@example.test', 'Lease test')", [userId]);
  await database.query("INSERT INTO games (id, author_id, slug) VALUES ($1, $2, 'lease-test')", [gameId, userId]);
  await database.query("INSERT INTO generation_jobs (id, user_id, game_id, prompt) VALUES ($1, $2, $3, 'Lease test')",
    [jobId, userId, gameId]);

  const legacyVersion = randomUUID();
  await database.query(`
    INSERT INTO game_versions (id, game_id, source, status, title, description, tags, instructions, cover_key, manifest_key, archived_source_job_id)
    VALUES ($1, $2, 'seed', 'ready', 'legacy', 'legacy', ARRAY['legacy'], 'legacy', 'cover.png', 'manifest.json', $3)
  `, [legacyVersion, gameId, jobId]);
  await database.query('UPDATE games SET published_version_id = $2, published_at = clock_timestamp() WHERE id = $1', [gameId, legacyVersion]);
  for (const name of migrations.filter((name) => name >= '009')) {
    await database.query(await readFile('db/migrations/' + name, 'utf8'));
  }
  const { rows: [upgraded] } = await database.query(`
    SELECT j.mode, j.instruction, g.published_version_id, g.publication_revision, v.version_number, v.archived_source_job_id
      FROM generation_jobs j JOIN games g ON g.id = j.game_id JOIN game_versions v ON v.id = g.published_version_id
     WHERE j.id = $1
  `, [jobId]);
  assert.deepEqual(upgraded, {mode: 'create', instruction: 'Lease test', published_version_id: legacyVersion,
    publication_revision: 1, version_number: 1, archived_source_job_id: jobId});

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
  assert.equal(await recordProgress(database, third, {
    step: 'checking_input', type: 'retryable_error', summary: 'Storage unavailable', durationMs: 10,
    retryErrorCode: 'ASSET_READ_INTERRUPTED',
  }), true);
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
    status: 'failed', attempts: 3, error_code: 'ASSET_READ_INTERRUPTED', lease_cleared: true, claim_cleared: true,
  });
  assert.deepEqual(events.map((event) => [event.attempt, event.event_type]),
    [[1, 'claimed'], [2, 'reclaimed'], [3, 'reclaimed'], [3, 'retryable_error'], [3, 'failed']]);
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
  assert.equal(await writeGraphCheckpoint(database, previous, checkpoint, event), false);
  assert.equal(await saveCandidate(database, previous, { ...invalid, revision: 1 }, event), false);
  assert.equal(await reserveRepair(database, previous, 2, event), false);
  assert.equal(await reserveRepair(database, current, 2, event), true);
  assert.equal(await reserveRepair(database, current, 3, event), false);
  const source = 'defineGame({init(config) { return {}; }, update(state, dt, input) {}, render(state, draw) { draw.rect(10, 10, 20, 20, "#fff"); }});';
  assert.deepEqual(validateGame(source, null), []);
  assert.equal(await saveCandidate(database, current, {
    source, revision: 2, diagnostics: null, digest: sha256(source), validatorVersion,
  }, event), true);
  const committedVersion = randomUUID();
  const manifest = { gameId: versionGameId, versionId: committedVersion, cover: 'cover.svg' };
  const smokeCheckpoint = await readCheckpoint(database, current);
  assert.deepEqual(await requestSmoke({ source: smokeCheckpoint.candidate, asset: null }, new AbortController().signal), []);
  assert.equal(await writeGraphCheckpoint(database, current, {
    ...smokeCheckpoint, smoke_sha256: smokeCheckpoint.validated_sha256, smoke_version: smokeVersion,
  }, event), true);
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

  const rejectedGameId = randomUUID();
  const rejectedJobId = randomUUID();
  await database.query("INSERT INTO games (id, author_id, slug) VALUES ($1, $2, 'rejected-game')", [rejectedGameId, userId]);
  await database.query("INSERT INTO generation_jobs (id, user_id, game_id, prompt) VALUES ($1, $2, $3, 'Generate')",
    [rejectedJobId, userId, rejectedGameId]);
  const rejected = await take();
  assert.equal(rejected?.id, rejectedJobId);
  assert.equal(await savePlan(database, rejected, plan, event), true);
  const rejectedEvent = { ...event, type: 'rejected' };
  for (const [revision, source] of ['let x = ;', 'defineGame({});', 'const x = 1;'].entries()) {
    if (revision) assert.equal(await reserveRepair(database, rejected, revision, { ...event, type: 'started' }), true);
    const diagnostics = validateGame(source, null);
    assert.equal(diagnostics.length, 1);
    assert.equal(await saveCandidate(database, rejected, {
      source, revision, diagnostics, digest: null, validatorVersion: null,
    }, rejectedEvent), true);
  }
  const storage = connectStorage();
  try {
    await generate(database, storage, responsesModel(), rejected, new AbortController().signal);
  } finally {
    storage.client.destroy();
  }
  const { rows: [exhausted] } = await database.query(`
    SELECT j.status, j.error_code, j.result_version_id, c.repairs_reserved,
           (SELECT count(*)::int FROM game_versions WHERE source_job_id = j.id) AS versions
      FROM generation_jobs j JOIN generation_checkpoints c ON c.job_id = j.id WHERE j.id = $1
  `, [rejectedJobId]);
  assert.deepEqual(exhausted, {
    status: 'failed', error_code: 'VALIDATION_FAILED', result_version_id: null, repairs_reserved: 2, versions: 0,
  });
  const graphStorage = connectStorage();
  const model = responsesModel();
  assert.equal(model.testFixture, true);
  const modes = [];
  try {
    const remixGame = randomUUID();
    await database.query("INSERT INTO games (id, author_id, slug) VALUES ($1, $2, 'remix-game')", [remixGame, userId]);
    let base = null;
    for (const [mode, target] of [['create', remixGame], ['iterate', remixGame], ['remix', rejectedGameId]]) {
      const graphJob = randomUUID();
      await database.query(`
        INSERT INTO generation_jobs (id, user_id, game_id, prompt, mode, base_version_id, asset_policy)
        VALUES ($1, $2, $3, 'Move and win', $4, $5, 'inherit')
      `, [graphJob, userId, target, mode, base]);
      const claimed = await take();
      assert.equal(claimed.id, graphJob);
      await generate(database, graphStorage, model, claimed, new AbortController().signal);
      const { rows: [result] } = await database.query(`
        SELECT v.id, v.parent_version_id, v.version_number, v.design_json, v.change_summary,
               ARRAY(SELECT agent FROM agent_events WHERE job_id = j.id AND event_type = 'completed') agents
          FROM generation_jobs j JOIN game_versions v ON v.id = j.result_version_id WHERE j.id = $1
      `, [graphJob]);
      assert.equal(result.parent_version_id, base);
      assert.ok(result.design_json.title);
      assert.equal(result.version_number, mode === 'iterate' ? 2 : 1);
      assert.ok(result.agents.includes(mode === 'create' ? 'Planner' : 'IterationPlanner'));
      assert.ok(result.agents.includes(mode === 'create' ? 'Coder' : 'Patcher'));
      if (mode !== 'create') assert.equal(result.change_summary, '已更新目标');
      base = result.id;
      modes.push(mode);
    }
  } finally {
    graphStorage.client.destroy();
  }
  console.log(JSON.stringify({
    upgraded008: true, modes, parallelClaims: claims.length, staleWritesRejected: true, final, events,
    repairReservationsSurviveReclaim: true, unpublishedAtomicVersion: stored, exhausted,
  }, null, 2));
} finally {
  await database.end();
  try {
    await admin.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
  } finally {
    await admin.end();
  }
}
