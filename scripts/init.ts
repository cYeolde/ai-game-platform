import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { CreateBucketCommand, GetObjectCommand, HeadBucketCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { manifestSchema, objectContentType, versionPrefix } from '../packages/contracts/src/play.js';
import { connectDatabase, connectStorage } from '../packages/platform/src/config.js';

const database = connectDatabase();
const { client, bucket } = connectStorage();
const migrationFolder = resolve('db/migrations');
const sampleFolder = resolve('db/seeds/star-catcher');
const previousSeedVersionIds = [
  '20000000-0000-4000-8000-000000000001',
  '20000000-0000-4000-8000-000000000002',
];

async function migrateAndSeed() {
  const connection = await database.connect();
  try {
    await connection.query('SELECT pg_advisory_lock(4015173)');
    await connection.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    const migrations = (await readdir(migrationFolder)).filter((name) => /^\d+_.+\.sql$/.test(name)).sort();
    for (const filename of migrations) {
      const existing = await connection.query('SELECT 1 FROM schema_migrations WHERE filename = $1', [filename]);
      if (existing.rowCount) continue;
      const sql = await readFile(resolve(migrationFolder, filename), 'utf8');
      await connection.query('BEGIN');
      await connection.query(sql);
      await connection.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [filename]);
      await connection.query('COMMIT');
      console.info(`Applied migration ${filename}`);
    }

    const manifest = manifestSchema.parse(JSON.parse(await readFile(resolve(sampleFolder, 'manifest.json'), 'utf8')));
    const prefix = versionPrefix(manifest.gameId, manifest.versionId);
    await ensureBucket();
    for (const path of [manifest.entry, 'runtime-shell.js', 'game.js', 'runtime.css', manifest.cover, 'manifest.json']) {
      const file = path === 'runtime-shell.js'
        ? resolve('dist/packages/runtime-shell/src/runtime-shell.js')
        : resolve(sampleFolder, path);
      await ensureObject(prefix + path, await readFile(file), objectContentType(path));
    }
    await connection.query('BEGIN');
    await connection.query(`
      INSERT INTO users (id, email, display_name)
      VALUES ('30000000-0000-4000-8000-000000000001', 'arcade@example.invalid', '街机工坊')
      ON CONFLICT (id) DO NOTHING
    `);
    const freshGame = await connection.query(`
      INSERT INTO games (id, author_id, slug)
      VALUES ($1, '30000000-0000-4000-8000-000000000001', 'star-catcher')
      ON CONFLICT (id) DO NOTHING
    `, [manifest.gameId]);
    await connection.query(await readFile(resolve(sampleFolder, 'seed.sql'), 'utf8'), [
      manifest.gameId, manifest.versionId, manifest.title, manifest.instructions,
      prefix + manifest.cover, prefix + 'manifest.json',
    ]);
    await connection.query(`
      UPDATE games
         SET published_version_id = $2, published_at = COALESCE(published_at, now())
       WHERE id = $1 AND ($4 OR published_version_id = ANY($3::uuid[]))
         AND EXISTS (SELECT 1 FROM game_versions WHERE id = $2 AND game_id = $1 AND status = 'ready')
    `, [manifest.gameId, manifest.versionId, previousSeedVersionIds, freshGame.rowCount === 1]);
    await connection.query('COMMIT');
    console.info(`Verified sample package ${prefix}`);
  } catch (error) {
    await connection.query('ROLLBACK');
    throw error;
  } finally {
    await connection.query('SELECT pg_advisory_unlock(4015173)');
    connection.release();
  }
}

async function ensureBucket() {
  try {
    await client.send(new HeadBucketCommand({ Bucket: bucket }));
  } catch (error) {
    if (!(error instanceof Error) || !['NotFound', 'NoSuchBucket', '404'].includes(error.name)) throw error;
    await client.send(new CreateBucketCommand({ Bucket: bucket }));
  }
}

async function readObject(key: string) {
  try {
    const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    if (!object.Body) throw new Error('Object body missing');
    return Buffer.from(await object.Body.transformToByteArray());
  } catch (error) {
    if (error instanceof Error && ['NoSuchKey', 'NotFound'].includes(error.name)) return undefined;
    throw error;
  }
}

async function ensureObject(key: string, body: Buffer, contentType: string | undefined) {
  let stored = await readObject(key);
  if (!stored) {
    await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType, IfNoneMatch: '*' }));
    stored = await readObject(key);
  }
  if (!stored?.equals(body)) throw new Error(`Seed object does not match versioned source: ${key}`);
}

try {
  await migrateAndSeed();
} catch (error) {
  console.error('Database or storage initialization failed', {
    name: error instanceof Error ? error.name : 'Unknown',
    code: error && typeof error === 'object' && 'code' in error ? error.code : undefined,
  });
  process.exitCode = 1;
} finally {
  client.destroy();
  await database.end();
}
