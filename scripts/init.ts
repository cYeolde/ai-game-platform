import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { CreateBucketCommand, GetObjectCommand, HeadBucketCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { z } from 'zod';
import type { PoolClient } from 'pg';
import { gameIdSchema, isPackageFile, manifestSchema, objectContentType, slugSchema, versionPrefix } from '../packages/contracts/src/play.js';
import { connectDatabase, connectStorage } from '../packages/platform/src/config.js';

const database = connectDatabase();
const { client, bucket } = connectStorage();
const migrationFolder = resolve('db/migrations');
const samplesFolder = resolve('db/seeds');
const sampleSchema = z.strictObject({
  slug: slugSchema,
  description: z.string().min(1).max(500),
  tags: z.array(z.string().min(1).max(40)).min(1).max(6),
  themeColor: z.string().regex(/^#[a-fA-F0-9]{6}$/).default('#352850'),
  archive: z.strictObject({
    jobId: gameIdSchema,
    publishedAt: z.iso.datetime(),
    hashes: z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/)),
  }).optional(),
});
// Earlier installations of the two hand-written samples contain these original Shell bytes.
const earlierSampleShellSha256 = '6bfebc359f19fecbf42db512a627928c2ff9c683ccab3e86812cdf9ab6cad2da';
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

    await ensureBucket();
    const samples = await readdir(samplesFolder, { withFileTypes: true });
    for (const sample of samples.filter((entry) => entry.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
      await seedSample(connection, resolve(samplesFolder, sample.name));
    }
  } catch (error) {
    await connection.query('ROLLBACK');
    throw error;
  } finally {
    await connection.query('SELECT pg_advisory_unlock(4015173)');
    connection.release();
  }
}

async function seedSample(connection: PoolClient, folder: string) {
  const sample = sampleSchema.parse(JSON.parse(await readFile(resolve(folder, 'sample.json'), 'utf8')));
  const manifestBytes = await readFile(resolve(folder, 'manifest.json'));
  const manifest = manifestSchema.parse(JSON.parse(manifestBytes.toString('utf8')));
  const prefix = versionPrefix(manifest.gameId, manifest.versionId);
  const assets = Object.values(manifest.assets);
  const paths = ['manifest.json', manifest.entry, 'runtime-shell.js', 'game.js', 'runtime.css',
    manifest.cover, ...assets.map((asset) => asset.path)];
  if (!paths.every(isPackageFile) || !manifest.cover.startsWith('cover.') ||
      assets.some((asset) => !asset.path.startsWith('assets/') || objectContentType(asset.path) !== asset.mediaType) ||
      new Set(paths).size !== paths.length || (sample.archive && Object.keys(sample.archive.hashes).length !== paths.length)) {
    throw new Error('Invalid sample package file list: ' + prefix);
  }

  const files = await Promise.all(paths.map(async (path) => {
    const filename = resolve(folder, path);
    const bytes = path === 'manifest.json' ? manifestBytes : await readFile(filename);
    if (sample.archive && createHash('sha256').update(bytes).digest('hex') !== sample.archive.hashes[path]) {
      throw new Error('Archived sample checksum mismatch: ' + prefix + path);
    }
    return { path, bytes };
  }));
  for (const { path, bytes } of files) {
    const historicalShell = path === 'runtime-shell.js' && !sample.archive &&
      (sample.slug === 'lighthouse-maze' || sample.slug === 'star-catcher');
    await ensureObject(prefix + path, bytes, objectContentType(path), historicalShell ? earlierSampleShellSha256 : undefined);
  }

  await connection.query('BEGIN');
  await connection.query(`
    INSERT INTO users (id, email, display_name)
    VALUES ('30000000-0000-4000-8000-000000000001', 'arcade@example.invalid', '街机工坊')
    ON CONFLICT (id) DO NOTHING
  `);
  const freshGame = await connection.query(`
    INSERT INTO games (id, author_id, slug)
    VALUES ($1, '30000000-0000-4000-8000-000000000001', $2)
    ON CONFLICT (id) DO NOTHING
  `, [manifest.gameId, sample.slug]);
  await connection.query(`
    INSERT INTO game_versions
      (id, game_id, source, status, title, description, instructions, tags, cover_key, manifest_key,
       theme_color, archived_source_job_id)
    VALUES ($1, $2, 'seed', 'ready', $3, $4, $5, $6, $7, $8, $9, $10)
    ON CONFLICT (id) DO UPDATE SET archived_source_job_id = EXCLUDED.archived_source_job_id
      WHERE game_versions.game_id = EXCLUDED.game_id
        AND game_versions.source_job_id = EXCLUDED.archived_source_job_id
        AND game_versions.archived_source_job_id IS NULL
  `, [manifest.versionId, manifest.gameId, manifest.title, sample.description, manifest.instructions,
    sample.tags, prefix + manifest.cover, prefix + 'manifest.json', sample.themeColor, sample.archive?.jobId]);
  const oldVersions = sample.slug === 'star-catcher' ? previousSeedVersionIds : [];
  await connection.query(`
    UPDATE games
       SET published_version_id = $2, published_at = COALESCE(published_at, $5::timestamptz, now()),
           publication_revision = publication_revision + 1, publication_updated_at = clock_timestamp()
     WHERE id = $1 AND ($4 OR (publication_revision = 1 AND published_version_id = ANY($3::uuid[])))
       AND EXISTS (SELECT 1 FROM game_versions WHERE id = $2 AND game_id = $1 AND status = 'ready')
  `, [manifest.gameId, manifest.versionId, oldVersions, freshGame.rowCount === 1, sample.archive?.publishedAt]);
  await connection.query('COMMIT');
  console.info(`Verified sample package ${prefix}`);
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

async function ensureObject(key: string, body: Buffer, contentType: string | undefined, historicalSha256?: string) {
  let stored = await readObject(key);
  if (!stored) {
    await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType, IfNoneMatch: '*' }));
    stored = await readObject(key);
  }
  if (stored?.equals(body)) return;
  if (stored && historicalSha256 && createHash('sha256').update(stored).digest('hex') === historicalSha256) return;
  throw new Error(`Seed object does not match versioned source: ${key}`);
}

try {
  await migrateAndSeed();
} catch (error) {
  console.error('Database or storage initialization failed', {
    name: error instanceof Error ? error.name : 'Unknown',
    message: error instanceof Error && /^(?:Invalid sample package|Archived sample checksum|Seed object does not match)/.test(error.message)
      ? error.message : undefined,
    code: error && typeof error === 'object' && 'code' in error ? error.code : undefined,
  });
  process.exitCode = 1;
} finally {
  client.destroy();
  await database.end();
}
