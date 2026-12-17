import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chromium, expect } from '@playwright/test';

const [project] = process.argv.slice(2);
assert.match(project ?? '', /^(?:museplay-boundary(?:-[\w-]+)?|game-versions-check)$/);
const baseURL = process.env.PLAYWRIGHT_BASE_URL;
const runtime = process.env.PLAYWRIGHT_RUNTIME_ORIGIN;
assert.ok(baseURL && runtime, 'Set the Web and Runtime origins for the isolated Compose project');

function worker(source, args) {
  const procedure = `
    import { Pool } from 'pg';
    import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
    import { connectStorage } from './dist/packages/platform/src/config.js';
    const args = JSON.parse(process.argv[2]);
    const db = new Pool();
    try { ${source} } finally { await db.end(); }
  `;
  return execFileSync('docker', ['exec', '-i', project + '-worker-1',
    'node', '--input-type=module', '-', JSON.stringify(args)], { input: procedure, encoding: 'utf8' }).trim();
}

function query(statement, params) {
  worker('await db.query(args.statement, args.params);', { statement, params });
}

const gameId = randomUUID();
const slug = 'runtime-grace-' + gameId;
const [oldId, newId, privateId] = Array.from({ length: 3 }, () => randomUUID());
const prefix = (versionId) => 'games/' + gameId + '/versions/' + versionId + '/';
const setup = `
  const [gameId, slug, oldId, newId, privateId] = args;
  const { rows: [seed] } = await db.query(
    "SELECT g.author_id, v.* FROM games g JOIN game_versions v ON v.id = g.published_version_id WHERE g.slug = 'star-catcher'");
  const { client, bucket } = connectStorage();
  try {
    const seedPrefix = seed.manifest_key.slice(0, -'manifest.json'.length);
    for (const path of ['cover.png', 'manifest.json', 'index.html', 'runtime.css', 'runtime-shell.js', 'game.js']) {
      const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: seedPrefix + path }));
      const bytes = await object.Body.transformToByteArray();
      for (const versionId of [oldId, newId, privateId]) {
        const value = path === 'manifest.json'
          ? JSON.stringify({ ...JSON.parse(Buffer.from(bytes).toString('utf8')), gameId, versionId }) : bytes;
        await client.send(new PutObjectCommand({
          Bucket: bucket, Key: 'games/' + gameId + '/versions/' + versionId + '/' + path, Body: value,
        }));
      }
    }
  } finally { client.destroy(); }
  await db.query('INSERT INTO games (id, author_id, slug) VALUES ($1, $2, $3)', [gameId, seed.author_id, slug]);
  for (const id of [oldId, newId, privateId]) {
    const prefix = 'games/' + gameId + '/versions/' + id + '/';
    await db.query(
      "INSERT INTO game_versions (id, game_id, source, status, title, description, instructions, tags, cover_key, manifest_key) " +
      "VALUES ($1, $2, 'seed', 'ready', $3, $4, $5, $6, $7, $8)",
      [id, gameId, seed.title, seed.description, seed.instructions, seed.tags, prefix + 'cover.png', prefix + 'manifest.json']);
  }
  await db.query('UPDATE games SET published_version_id = $2, published_at = clock_timestamp() WHERE id = $1', [gameId, oldId]);
`;

async function assertObjects(versionId, status) {
  for (const path of ['manifest.json', 'index.html', 'game.js', 'cover.png']) {
    const response = await fetch(new URL(prefix(versionId) + path, runtime), { headers: { Origin: baseURL } });
    assert.equal(response.status, status, path);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    if (path === 'manifest.json') {
      assert.equal(response.headers.get('access-control-allow-origin'), baseURL);
      if (status === 200) assert.equal((await response.json()).versionId, versionId);
    }
    if (!response.bodyUsed) await response.body?.cancel();
  }
}

const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL });
try {
  worker(setup, [gameId, slug, oldId, newId, privateId]);
  const page = await browser.newPage({ baseURL });
  const detailPath = '/api/games/' + slug;
  const oldGame = await (await page.request.get(detailPath)).json();
  assert.equal(oldGame.versionId, oldId);
  await assertObjects(newId, 404);
  await assertObjects(privateId, 404);

  await page.route(oldGame.manifestUrl, async (route) => {
    query(`
      WITH superseded AS (
        UPDATE game_versions SET superseded_at = clock_timestamp() WHERE game_id = $1 AND id = $2 RETURNING id
      )
      UPDATE games SET published_version_id = $3
       WHERE id = $1 AND published_version_id = (SELECT id FROM superseded)
    `, [gameId, oldId, newId]);
    await route.continue();
  }, { times: 1 });
  await page.goto('/play/' + slug);
  await expect(page.getByText('游戏已就绪')).toBeVisible();
  await expect(page.locator('iframe')).toHaveAttribute('src', new RegExp(oldId));
  await assertObjects(oldId, 200);
  await assertObjects(newId, 200);
  await assertObjects(privateId, 404);

  const [detail, list, discover] = await Promise.all([detailPath, '/api/games', '/api/discover']
    .map(async (path) => (await page.request.get(path)).json()));
  for (const rows of [[detail], list, discover.items]) {
    assert.deepEqual(rows.filter((game) => game.id === gameId).map((game) => game.versionId), [newId]);
  }

  query("UPDATE game_versions SET superseded_at = clock_timestamp() - interval '10 minutes' WHERE id = $1", [oldId]);
  await assertObjects(oldId, 404);
  await page.route('**' + detailPath, (route) => route.fulfill({ json: oldGame }), { times: 1 });
  await page.reload();
  await expect(page.getByText('此版本的游戏文件已不可用。', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: '重试' }).click();
  await expect(page.getByText('游戏已就绪')).toBeVisible();
  await expect(page.locator('iframe')).toHaveAttribute('src', new RegExp(newId));

  query("UPDATE game_versions SET superseded_at = clock_timestamp() - interval '9 minutes' WHERE id = $1", [oldId]);
  await assertObjects(oldId, 200);
  execFileSync('docker', ['exec', project + '-api-1', 'npm', 'run', 'revoke-version', '--', gameId, oldId, 'grace test']);
  await assertObjects(oldId, 404);
  await assertObjects(newId, 200);
  console.log('Passed: in-flight old package, current-only public APIs, never-published denial, grace expiration, Play retry, immediate revocation.');
} finally {
  await browser.close();
  worker(`
    const gameId = args;
    const connection = await db.connect();
    try {
      await connection.query('BEGIN');
      await connection.query('DELETE FROM play_events WHERE game_id = $1', [gameId]);
      await connection.query('UPDATE games SET published_version_id = NULL, published_at = NULL WHERE id = $1', [gameId]);
      await connection.query('DELETE FROM game_versions WHERE game_id = $1', [gameId]);
      await connection.query('DELETE FROM games WHERE id = $1', [gameId]);
      await connection.query('COMMIT');
    } finally { connection.release(); }
  `, gameId);
}
