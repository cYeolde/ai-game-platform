import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium, expect } from '@playwright/test';

const [project, override, browserOutput] = process.argv.slice(2);
assert.match(project ?? '', /^game-p4-[\w-]+$/);
assert.ok(override && browserOutput, 'Supply the isolated Compose override and browser output directory');
const baseURL = process.env.PLAYWRIGHT_BASE_URL;
assert.ok(baseURL, 'Supply the Web URL for the isolated P4 project');
const compose = ['compose', '-p', project, '-f', 'compose.yaml', '-f', override];
const docker = (args, input) => execFileSync('docker', [...compose, ...args], {
  encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'],
}).trim();
const query = (statement, params = []) => JSON.parse(docker(
  ['exec', '-T', 'api', 'node', '--input-type=module', '-', statement, JSON.stringify(params)],
  "import { Pool } from 'pg'; const db = new Pool(); try { const result = await db.query(process.argv[2], JSON.parse(process.argv[3])); console.log(JSON.stringify(result.rows)); } finally { await db.end(); }",
));

const games = () => query(`
  SELECT g.slug, v.id AS version_id, g.published_at, v.archived_source_job_id
    FROM games g JOIN game_versions v ON g.published_version_id = v.id
   ORDER BY g.slug
`);
const before = games();
assert.equal(before.length, 3);
docker(['run', '--rm', '--no-deps', '-T', 'init']);
assert.deepEqual(games(), before);

async function evidence(name) {
  for (const dir of await readdir(browserOutput, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const content = await readFile(join(browserOutput, dir.name, name), 'utf8')
      .catch((error) => { if (error.code !== 'ENOENT') throw error; });
    if (content) return JSON.parse(content);
  }
  throw new Error('Missing Playwright evidence: ' + name);
}
const { events } = await evidence('play-success.json');
const recovery = await evidence('play-recovery.json');
const { event: duplicate, checks } = await evidence('event-api.json');
const observed = [...events, ...recovery, duplicate];
const stored = query(`
  SELECT play_session_id AS "playSessionId", game_id AS "gameId", version_id AS "versionId",
         event_type AS "eventType", duration_ms AS "durationMs", error_code AS "errorCode"
    FROM play_events WHERE play_session_id = ANY($1::uuid[]) ORDER BY id
`, [observed.map((event) => event.playSessionId)]);
const order = (a, b) => (a.playSessionId + a.eventType).localeCompare(b.playSessionId + b.eventType);
assert.deepEqual(stored.sort(order), observed.map((event) => ({ durationMs: null, errorCode: null, ...event })).sort(order));

const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL });
const page = await browser.newPage({ baseURL });
try {
  const response = await page.request.get('/api/games/star-catcher');
  assert.equal(response.status(), 200);
  const game = await response.json();
  const key = new URL(game.manifestUrl).pathname.slice(1);
  const deleteObject = `
    import { DeleteObjectCommand } from '@aws-sdk/client-s3';
    import { connectStorage } from './dist/packages/platform/src/config.js';
    const { client, bucket } = connectStorage();
    try { await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: process.argv[2] })); }
    finally { client.destroy(); }
  `;
  try {
    docker(['run', '--rm', '--no-deps', '-T', 'init', 'node', '--input-type=module', '-', key], deleteObject);
    const missing = page.waitForResponse((item) => item.url() === game.manifestUrl);
    const sent = page.waitForResponse((item) => item.url().endsWith('/api/play-events') &&
      item.request().postDataJSON()?.eventType === 'load_error');
    await page.goto('/play/star-catcher');
    assert.equal((await missing).status(), 404);
    await expect(page.getByRole('alert')).toContainText('游戏文件缺失');
    const reported = await sent;
    assert.equal(reported.status(), 204);
    const { playSessionId } = reported.request().postDataJSON();
    assert.deepEqual(query('SELECT error_code FROM play_events WHERE play_session_id = $1 AND event_type = $2',
      [playSessionId, 'load_error']), [{ error_code: 'MANIFEST_NOT_FOUND' }]);
  } finally {
    docker(['run', '--rm', '--no-deps', '-T', 'init']);
  }
  await page.getByRole('button', { name: '重试' }).click();
  await expect(page.getByText('游戏已就绪')).toBeVisible();
  const event = { gameId: game.id, versionId: game.versionId, playSessionId: randomUUID(), eventType: 'load_start' };
  let limited = false;
  for (let i = 0; i <= 120; i++) {
    const result = await page.request.post('/api/play-events', { data: event });
    if (result.status() === 429) {
      assert.ok(Number(result.headers()['retry-after']) > 0);
      limited = true;
      break;
    }
    assert.equal(result.status(), 204);
  }
  assert.ok(limited);
  console.log(JSON.stringify({ games: before, repeatedInitialization: true, checks, stored,
    missingManifest: { runtimeStatus: 404, errorCode: 'MANIFEST_NOT_FOUND', recovered: true }, rateLimited: limited }, null, 2));
} finally {
  await browser.close();
}
