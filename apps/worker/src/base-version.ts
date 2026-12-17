import sharp from 'sharp';
import type { Pool } from 'pg';
import { designSchema, maxGameBytes } from '../../../packages/contracts/src/generation.js';
import { manifestSchema, objectContentType, versionPrefix } from '../../../packages/contracts/src/play.js';
import { GenerationError } from './responses.js';
import type { BaseContext } from './responses.js';
import { readPackageObject, sha256 } from './storage.js';
import type { Claim } from './queue.js';
import type { Asset, Storage } from './storage.js';

export async function readBaseVersion(database: Pool, storage: Storage, job: Claim, signal: AbortSignal) {
  const { rows: [version] } = await database.query<{
    id: string; game_id: string; title: string; description: string; instructions: string;
    design_json: unknown; source_sha256: string | null; manifest_key: string;
  }>(`
    SELECT v.* FROM game_versions v JOIN games g ON g.id = v.game_id
     WHERE v.id = $1 AND v.status = 'ready'
       AND (($2 = 'iterate' AND g.id = $3 AND g.author_id = $4)
         OR ($2 = 'remix' AND (g.author_id = $4 OR g.published_version_id = v.id
           OR (g.published_version_id IS NOT NULL AND v.superseded_at IS NOT NULL))))
  `, [job.base_version_id, job.mode, job.game_id, job.user_id]);
  if (!version) throw invalidBase();
  const prefix = versionPrefix(version.game_id, version.id);
  if (version.manifest_key !== prefix + 'manifest.json') throw invalidBase();
  const [manifestBytes, sourceBytes] = await Promise.all([
    readPackageObject(storage, version.manifest_key, 'application/json; charset=utf-8', 65_536, signal),
    readPackageObject(storage, prefix + 'game.js', 'text/javascript; charset=utf-8', maxGameBytes, signal),
  ]);
  let manifest: ReturnType<typeof manifestSchema.parse>;
  try {
    manifest = manifestSchema.parse(JSON.parse(manifestBytes.toString('utf8')));
    if (manifest.gameId !== version.game_id || manifest.versionId !== version.id) throw invalidBase();
  } catch {
    throw invalidBase();
  }
  const digest = sha256(sourceBytes);
  if (version.source_sha256 && version.source_sha256 !== digest) throw invalidBase();
  let source: string;
  try { source = new TextDecoder('utf-8', { fatal: true }).decode(sourceBytes); }
  catch { throw invalidBase(); }
  const base: BaseContext = {
    title: version.title, description: version.description, instructions: version.instructions, source,
    design: job.mode === 'remix' ? null : (designSchema.safeParse(version.design_json).data ?? null),
  };
  let asset: Asset | null = null;
  if (job.asset_policy === 'inherit') {
    const entries = Object.entries(manifest.assets);
    if (entries.length > 1) throw invalidBase();
    const entry = entries[0];
    if (entry) {
      const [id, image] = entry;
      if (!/^[a-f0-9-]{36}$/i.test(id) || !/^assets\/[a-zA-Z0-9_-]+\.(?:png|webp|jpe?g)$/.test(image.path) ||
          objectContentType(image.path)?.split(';')[0] !== image.mediaType) throw invalidBase();
      const objectKey = prefix + image.path;
      const bytes = await readPackageObject(storage, objectKey, image.mediaType, 5 * 1024 * 1024, signal);
      const metadata = await sharp(bytes, { limitInputPixels: 4096 ** 2 }).metadata().catch(() => { throw invalidBase(); });
      if (!metadata.width || !metadata.height || metadata.width > 4096 || metadata.height > 4096) throw invalidBase();
      asset = { id, object_key: objectKey, media_type: image.mediaType, width: metadata.width,
        height: metadata.height, bytes, byte_size: bytes.length, sha256: sha256(bytes) };
    }
  }
  return { base, asset, digest };
}

export function invalidBase() {
  return new GenerationError('BASE_VERSION_UNAVAILABLE', '读取基版或验证基版完整性失败。');
}
