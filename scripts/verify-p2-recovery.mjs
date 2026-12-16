import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, expect } from '@playwright/test';

const override = process.argv[2];
assert.ok(override, 'Supply the isolated Compose port override');
const project = ['compose', '-p', process.env.P2_RECOVERY_PROJECT ?? 'game-p2-review', '-f', 'compose.yaml', '-f', override];
const docker = (args, input) => execFileSync('docker', args, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const compose = (...args) => docker([...project, ...args]);
const probe = (service, code, ...args) => docker([...project, 'exec', '-T', service, 'node', '--input-type=module', '-', ...args], code);
const sql = (query, uid) => probe('api', [
  "import { Pool } from 'pg';",
  'const pool = new Pool();',
  'try { const result = await pool.query(process.argv[2], [process.argv[3]]); console.log(JSON.stringify(result.rows[0] ?? null)); }',
  'finally { await pool.end(); }',
].join('\n'), query, uid);
async function json(response, status) {
  assert.equal(response.status(), status);
  return response.json();
}

const minio = compose('ps', '-q', 'minio');
const worker = compose('ps', '-q', 'worker');
assert.ok(minio && worker && !worker.includes('\n'), 'Expected one running Worker and MinIO');
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL });
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:15173';
const page = await browser.newPage({ baseURL });
const prompt = '移动滑板躲开障碍并收集金币';
let paused = false;
let workerStopped = false;
let minioStopped = false;

async function fillComposer() {
  await page.getByLabel('游戏创意').fill(prompt);
  await page.getByLabel('附图').setInputFiles('db/seeds/star-catcher/cover.png');
}

try {
  const { user } = await json(await page.request.post('/api/auth/register', {
    data: { displayName: 'P2 回归', email: randomUUID() + '@example.test', password: randomUUID() },
  }), 201);
  await page.goto('/create');
  await expect(page.getByRole('heading', { name: '创作游戏' })).toBeVisible();
  compose('stop', 'worker');
  workerStopped = true;
  await fillComposer();
  const submitted = page.waitForResponse((response) =>
    response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/jobs');
  await page.getByRole('button', { name: '提交创意' }).click();
  const { jobId } = await json(await submitted, 202);
  const readJob = async () => json(await page.request.get('/api/jobs/' + jobId), 200);
  await expect(page.getByText('等待领取', { exact: true })).toBeVisible();
  assert.deepEqual((await readJob()).events, []);
  await page.reload();
  await expect(page.getByText('等待领取', { exact: true })).toBeVisible();
  await expect(page.getByText(prompt, { exact: true })).toBeVisible();

  docker(['pause', minio]);
  paused = true;
  docker(['start', worker]);
  workerStopped = false;
  await expect(page.getByText('处理中', { exact: true })).toBeVisible();
  assert.deepEqual((await readJob()).events.map(({ type }) => type), ['claimed']);
  await page.reload();
  await expect(page.getByText('处理中', { exact: true })).toBeVisible();
  const lease = () => Number(JSON.parse(sql(
    'SELECT extract(epoch FROM lease_expires_at) AS until FROM generation_jobs WHERE id = $1', jobId,
  )).until);
  const firstLease = lease();
  await expect.poll(lease, { timeout: 13_000, intervals: [750] }).toBeGreaterThan(firstLease + 5);
  compose('kill', '-s', 'SIGKILL', 'worker');
  workerStopped = true;
  assert.equal(docker(['inspect', '--format', '{{.State.ExitCode}}', worker]), '137');
  docker(['unpause', minio]);
  paused = false;
  docker(['start', worker]);
  workerStopped = false;

  await expect(page.getByText('生成失败', { exact: true })).toBeVisible({ timeout: 40_000 });
  const recovered = await readJob();
  assert.equal(recovered.attempts, 2);
  assert.equal(recovered.error.code, 'MODEL_NOT_CONFIGURED');
  const recoveryEvents = recovered.events.map(({ type }) => type);
  assert.deepEqual(recoveryEvents, ['claimed', 'reclaimed', 'completed', 'started', 'failed']);
  await page.reload();
  await expect(page.getByText('第 2 次领取', { exact: false })).toBeVisible();
  let terminalPolls = 0;
  const countPoll = (request) => {
    if (request.method() === 'GET' && new URL(request.url()).pathname === '/api/jobs/' + jobId) terminalPolls++;
  };
  page.on('request', countPoll);
  await delay(3300);
  page.off('request', countPoll);
  assert.equal(terminalPolls, 0);

  const draft = JSON.parse(sql('SELECT g.slug, g.published_version_id, a.object_key FROM generation_jobs j ' +
    'JOIN games g ON g.id = j.game_id JOIN assets a ON a.id = j.asset_id WHERE j.id = $1', jobId));
  assert.equal(draft.published_version_id, null);
  const visitor = await browser.newContext({ baseURL });
  try {
    const games = await json(await visitor.request.get('/api/games'), 200);
    assert.ok(!games.some((game) => game.slug === draft.slug));
    assert.equal((await visitor.request.get('/api/games/' + draft.slug)).status(), 404);
  } finally { await visitor.close(); }

  const policyProbe = [
    "import assert from 'node:assert/strict';",
    "import { connectStorage } from './dist/packages/platform/src/config.js';",
    "import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';",
    'const { client, bucket } = connectStorage();',
    'const [Key, action] = process.argv.slice(2);',
    'try {',
    "  if (action === 'anonymous') {",
    "    assert.equal((await fetch(process.env.S3_ENDPOINT + '/' + bucket + '/' + Key)).status, 403);",
    "  } else if (action === 'read-ok') {",
    '    const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key }));',
    '    assert.ok((await object.Body.transformToByteArray()).length > 0);',
    "  } else if (action === 'delete') {",
    '    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key }));',
    '  } else {',
    "    const command = action === 'read' ? new GetObjectCommand({ Bucket: bucket, Key })",
    "      : new PutObjectCommand({ Bucket: bucket, Key, Body: 'test', IfNoneMatch: '*' });",
    '    await assert.rejects(client.send(command), (error) => error.$metadata.httpStatusCode === 403);',
    '  }',
    '} finally { client.destroy(); }',
  ].join('\n');
  const seedKey = 'games/10000000-0000-4000-8000-000000000001/versions/20000000-0000-4000-8000-000000000003/manifest.json';
  for (const [service, key, action] of [
    ['api', draft.object_key, 'anonymous'], ['api', draft.object_key, 'read'], ['api', seedKey, 'write'],
    ['worker', seedKey, 'read-ok'], ['worker', draft.object_key, 'write'], ['runtime', draft.object_key, 'read'],
  ]) probe(service, policyProbe, key, action);

  probe('api', policyProbe, draft.object_key, 'delete');
  const missing = await json(await page.request.post('/api/jobs', {
    data: { prompt, assetId: recovered.assetId },
  }), 202);
  await page.goto('/create?job=' + missing.jobId);
  await expect(page.getByText('任务无法读取所附图片，请重新上传后提交。')).toBeVisible();
  const failed = await json(await page.request.get('/api/jobs/' + missing.jobId), 200);
  assert.deepEqual([failed.status, failed.step, failed.error.code, failed.result],
    ['failed', 'checking_input', 'ASSET_UNAVAILABLE', null]);
  assert.deepEqual(failed.events.map(({ type }) => type), ['claimed', 'failed']);

  const counts = () => sql('SELECT (SELECT count(*) FROM assets WHERE user_id = $1) AS assets, ' +
    '(SELECT count(*) FROM generation_jobs WHERE user_id = $1) AS jobs', user.id);
  const before = counts();
  compose('stop', 'minio');
  minioStopped = true;
  const upload = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/assets');
  await fillComposer();
  await page.getByRole('button', { name: '提交创意' }).click();
  const uploadFailure = await json(await upload, 503);
  assert.equal(uploadFailure.code, 'ASSET_UPLOAD_FAILED');
  assert.equal(typeof uploadFailure.requestId, 'string');
  await expect(page.getByRole('alert')).toHaveText('暂时无法保存图片，请稍后重试。');
  assert.equal(counts(), before);
  const interrupted = await json(await page.request.post('/api/jobs', {
    data: { prompt, assetId: recovered.assetId },
  }), 202);
  await expect.poll(() => {
    const logs = spawnSync('docker', ['logs', worker], { encoding: 'utf8' }).stderr;
    return /Worker stage interrupted, lease will expire\s*\{[^}]*\}/g[Symbol.match](logs)
      ?.some((entry) => entry.includes(interrupted.jobId) && entry.includes('checking_input'));
  }, { timeout: 22_000 }).toBe(true);
  const readInterrupted = async () => json(await page.request.get('/api/jobs/' + interrupted.jobId), 200);
  assert.equal((await readInterrupted()).status, 'running');
  docker(['start', minio]);
  minioStopped = false;
  await expect.poll(async () => (await readInterrupted()).error?.code, { timeout: 40_000, intervals: [1000] })
    .toBe('ASSET_UNAVAILABLE');
  const interruptedEvents = (await readInterrupted()).events.map(({ type }) => type);
  assert.deepEqual(interruptedEvents, ['claimed', 'retryable_error', 'reclaimed', 'failed']);

  // Simulate passage of time by expiring only the test account in PostgreSQL.
  sql("UPDATE sessions SET expires_at = now() - interval '1 second' WHERE user_id = $1", user.id);
  assert.deepEqual(await json(await page.request.get('/api/auth/session'), 200), { user: null });
  assert.equal((await page.request.get('/api/jobs/' + jobId)).status(), 401);
  await page.reload();
  await expect(page).toHaveURL(/\/login$/);

  console.log(JSON.stringify({
    jobId, pendingAndRunningReload: true, killedWorkerExit: 137, renewedLease: true, terminalPolls,
    attempts: recovered.attempts, recoveryEvents, storageScopeAndDraftVisibility: true,
    missingAsset: failed.error.code, unavailableStorage: uploadFailure.code, interruptedEvents, expiredSessionDenied: true,
  }, null, 2));
} finally {
  try {
    if (paused) docker(['unpause', minio]);
    if (minioStopped) docker(['start', minio]);
    if (workerStopped) docker(['start', worker]);
  } finally {
    await browser.close();
  }
}
